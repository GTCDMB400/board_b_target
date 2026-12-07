/* =====================================================================
   SLINGSHOT REFLEX  —  BOARD B  (satellite)
   micro:bit B  +  Hummingbird Bit B
   ---------------------------------------------------------------------
   WIRING FOR THIS BOARD
     Hummingbird LED port 1      -> LED for H2
     Hummingbird LED port 2      -> LED for H4
     Hummingbird sensor port 1   -> sensor at H2, aimed at H3   (near = H2, far = H3)
     Hummingbird sensor port 2   -> sensor at H2, aimed at H3   (second angle)
     Hummingbird sensor port 3   -> sensor at H2, aimed at H4   (near = H2, far = H4)

   WHAT THIS BOARD DOES
     It never decides anything. Board A picks the target and keeps score.
     This board:
       - lights its 2 LEDs when A says a hole is live (T message)
       - reads its 3 sensors and radios every ball it sees (EV message)
       - flashes / shows the score when A confirms a hit or a miss
     Its own copy of activated_hole is kept in sync by the radio, so the
     hole number is available on both boards.

   RADIO PROTOCOL  (group 137, both boards must match)
     A -> B   S                    start / reset game
     A -> B   T:<hole>:<pct>       hole is live, LED brightness pct
     A -> B   H:<hole>:<score>     hit confirmed
     A -> B   M:<hole>             window expired, miss
     A -> B   Q                    game over
     B -> A   EV:<hole>:<sensor>   "my sensor just saw a ball"

   MAKECODE
     1. makecode.microbit.org -> Advanced -> Extensions
     2. search "hummingbird" -> add "Hummingbird Bit"  (pxt-hummingbird-bit)
     3. paste this file into the JavaScript tab, download to micro:bit B
   ===================================================================== */

// ------------------------------- CONFIG ------------------------------
const RADIO_GROUP = 137        // must be the same on both boards
const WINDOW_MS = 1500         // only used to clear the LEDs if A goes quiet
const COOLDOWN_MS = 400        // ignore the same sensor re-firing this fast
const REARM_MS = 350           // sensor must read clean this long before it can fire again

const DELTA_CM = 5             // change from resting distance that counts as a ball
const NEAR_CM = 14             // closer than this = the sensor's own (top) hole
const USE_ABSOLUTE = false     // true = also fire when closer than ABSOLUTE_CM
const ABSOLUTE_CM = 20
const LIGHT_DELTA = 15         // light-sensor mode: brightness change that counts as a ball

const SENSOR_MODE = ["d", "d", "d"]   // "d" = distance sensor, "l" = light sensor
const SELF_HOLE = 2                   // the top hole this board is mounted on
const SENSOR_HOLE = [3, 3, 4]         // far hole each sensor is aimed at
const LED_HOLE = [2, 4]               // Hummingbird LED port 1 -> H2, port 2 -> H4

const DEBUG = true             // prints sensor values to the MakeCode console

// -------------------------------- STATE ------------------------------
let activated_hole = 0         // mirrored from board A
let score = 0                  // mirrored from board A
let running = false
let t_target = 0               // last time board A said a hole was live

let base = [0, 0, 0]           // resting reading of each sensor
let last_v = [0, 0, 0]
let armed = [true, true, true]
let clean_since = [0, 0, 0]
let last_trip = [-9999, -9999, -9999]
let last_debug = 0

// ------------------------------ HELPERS ------------------------------
function port3(n) {
    if (n == 1) return ThreePort.One
    if (n == 2) return ThreePort.Two
    return ThreePort.Three
}

function readSensor(i) {
    if (SENSOR_MODE[i] == "l") {
        return hummingbird.getSensor(SensorType.Light, port3(i + 1))
    }
    return hummingbird.getSensor(SensorType.Distance, port3(i + 1))
}

function tripped(i, v) {
    if (SENSOR_MODE[i] == "l") {
        if (v <= 0) return false
        return Math.abs(v - base[i]) > LIGHT_DELTA
    }
    if (v <= 0) return base[i] > 10
    if (USE_ABSOLUTE && v < ABSOLUTE_CM) return true
    return Math.abs(v - base[i]) > DELTA_CM
}

function holeFor(i, v) {
    if (SENSOR_MODE[i] == "l") return SENSOR_HOLE[i]
    if (v <= 0) return SELF_HOLE
    if (v < NEAR_CM) return SELF_HOLE
    return SENSOR_HOLE[i]
}

function calibrate() {
    for (let i = 0; i < 3; i++) {
        let v = readSensor(i)
        if (v > 0) {
            base[i] = v
            armed[i] = true
        } else {
            // 0 means the sensor is unplugged or has no reading: keep it
            // disarmed so it cannot fire a phantom hit on this round
            base[i] = 0
            armed[i] = false
        }
        clean_since[i] = 0
    }
}

function lightHole(hole, brightness) {
    for (let i = 0; i < LED_HOLE.length; i++) {
        hummingbird.setLED(port3(i + 1), LED_HOLE[i] == hole ? brightness : 0)
    }
}

// ------------------------------- SENSORS -----------------------------
function pollSensors() {
    let now = control.millis()
    for (let i = 0; i < 3; i++) {
        let v = readSensor(i)
        last_v[i] = v

        if (!armed[i]) {
            if (!tripped(i, v)) {
                if (clean_since[i] == 0) clean_since[i] = now
                if (now - clean_since[i] >= REARM_MS) {
                    armed[i] = true
                    clean_since[i] = 0
                    if (v > 0) base[i] = v
                }
            } else {
                clean_since[i] = 0
            }
            continue
        }

        if (tripped(i, v)) {
            armed[i] = false
            clean_since[i] = 0
            if (now - last_trip[i] >= COOLDOWN_MS) {
                last_trip[i] = now
                let hole = holeFor(i, v)
                if (DEBUG) serial.writeLine("TRIP s" + (i + 1) + "=" + v + " -> H" + hole)
                // send twice: one packet may be lost in a room full of robots
                radio.sendString("EV:" + hole + ":" + (i + 1))
                radio.sendString("EV:" + hole + ":" + (i + 1))
            }
        } else if (v > 0) {
            base[i] = base[i] + (v - base[i]) * 0.05
        }
    }
}

// -------------------------------- RADIO ------------------------------
radio.onReceivedString(function (msg) {
    let p = msg.split(":")
    let cmd = p[0]

    if (cmd == "S") {
        running = true
        score = 0
        activated_hole = 0
        lightHole(0, 0)
        calibrate()
        basic.showIcon(IconNames.Yes, 150)
        basic.clearScreen()
        serial.writeLine("GAME START")

    } else if (cmd == "T") {
        let h = parseInt(p[1])
        let pct = parseInt(p[2])
        if (!running) {
            running = true
            activated_hole = 0
        }
        if (h != activated_hole) {
            activated_hole = h
            calibrate()                 // new target: take a fresh baseline
            serial.writeLine("TARGET H" + h)
        }
        t_target = control.millis()
        lightHole(h, pct)

    } else if (cmd == "H") {
        activated_hole = parseInt(p[1])
        score = parseInt(p[2])
        lightHole(activated_hole, 100)
        basic.showIcon(IconNames.Yes, 120)
        basic.clearScreen()
        serial.writeLine("HIT  activated_hole=" + activated_hole + " score=" + score)

    } else if (cmd == "M") {
        activated_hole = parseInt(p[1])
        lightHole(0, 0)
        basic.showIcon(IconNames.No, 120)
        basic.clearScreen()
        serial.writeLine("MISS activated_hole=" + activated_hole)

    } else if (cmd == "Q") {
        running = false
        activated_hole = 0
        lightHole(0, 0)
        basic.clearScreen()
        serial.writeLine("GAME OVER  score=" + score)
    }
})

// ------------------------------- BUTTONS -----------------------------
input.onButtonPressed(Button.A, function () {
    basic.showString("S" + score)
    basic.clearScreen()
})

input.onButtonPressed(Button.B, function () {
    for (let i = 0; i < 3; i++) {
        basic.showString("S" + (i + 1))
        basic.showNumber(readSensor(i), 120)
        basic.pause(250)
    }
    basic.clearScreen()
})

// -------------------------------- LOOP -------------------------------
basic.forever(function () {
    if (!running) return

    pollSensors()
    let now = control.millis()

    // safety net: if board A stops talking, drop the LEDs instead of
    // leaving a target lit forever
    if (activated_hole != 0 && now - t_target > WINDOW_MS + 700) {
        activated_hole = 0
        lightHole(0, 0)
    }

    if (DEBUG && now - last_debug >= 250) {
        last_debug = now
        serial.writeLine("s=" + last_v[0] + "," + last_v[1] + "," + last_v[2] +
            " base=" + Math.round(base[0]) + "," + Math.round(base[1]) + "," + Math.round(base[2]) +
            " hole=" + activated_hole)
    }
})

// -------------------------------- START ------------------------------
radio.setGroup(RADIO_GROUP)
radio.setTransmitPower(7)
hummingbird.startHummingbird()
basic.showIcon(IconNames.SmallHeart, 300)
basic.clearScreen()
serial.writeLine("BOARD B ready")