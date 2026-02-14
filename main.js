document.addEventListener("DOMContentLoaded", function(event) {

    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

    const globalGain = audioCtx.createGain();
    globalGain.gain.setValueAtTime(0.8, audioCtx.currentTime);
    globalGain.connect(audioCtx.destination);

    // ── LFO setup (tremolo on master gain) ──────────────────────────
    const lfo = audioCtx.createOscillator();
    const lfoGain = audioCtx.createGain();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(3, audioCtx.currentTime);
    lfoGain.gain.setValueAtTime(0, audioCtx.currentTime); // off by default
    lfo.connect(lfoGain);
    lfoGain.connect(globalGain.gain); // modulates master volume
    lfo.start();

    const keyboardFrequencyMap = {
        '90': 261.625565300598634,  //Z - C
        '83': 277.182630976872096, //S - C#
        '88': 293.664767917407560,  //X - D
        '68': 311.126983722080910, //D - D#
        '67': 329.627556912869929,  //C - E
        '86': 349.228231433003884,  //V - F
        '71': 369.994422711634398, //G - F#
        '66': 391.995435981749294,  //B - G
        '72': 415.304697579945138, //H - G#
        '78': 440.000000000000000,  //N - A
        '74': 466.163761518089916, //J - A#
        '77': 493.883301256124111,  //M - B
        '81': 523.251130601197269,  //Q - C
        '50': 554.365261953744192, //2 - C#
        '87': 587.329535834815120,  //W - D
        '51': 622.253967444161821, //3 - D#
        '69': 659.255113825739859,  //E - E
        '82': 698.456462866007768,  //R - F
        '53': 739.988845423268797, //5 - F#
        '84': 783.990871963498588,  //T - G
        '54': 830.609395159890277, //6 - G#
        '89': 880.000000000000000,  //Y - A
        '55': 932.327523036179832, //7 - A#
        '85': 987.766602512248223,  //U - B
    }

    window.addEventListener('keydown', keyDown, false);
    window.addEventListener('keyup', keyUp, false);

    // Each key maps to { oscillators: [...], gains: [...], noteGain: GainNode }
    activeOscillators = {}

    // ── UI helpers ──────────────────────────────────────────────────
    function getVal(id) { return parseFloat(document.getElementById(id).value); }
    function getStr(id) { return document.getElementById(id).value; }

    // Wire up slider value displays
    const sliders = ['partials', 'mod-freq', 'mod-depth', 'attack', 'decay', 'sustain', 'release', 'lfo-rate', 'lfo-depth'];
    sliders.forEach(function(id) {
        const el = document.getElementById(id);
        const valEl = document.getElementById(id + '-val');
        el.addEventListener('input', function() { valEl.textContent = el.value; });
    });

    // LFO toggle and live-update
    document.getElementById('lfo-toggle').addEventListener('change', function() {
        if (this.checked) {
            lfoGain.gain.setValueAtTime(getVal('lfo-depth'), audioCtx.currentTime);
        } else {
            lfoGain.gain.setValueAtTime(0, audioCtx.currentTime);
        }
    });
    document.getElementById('lfo-rate').addEventListener('input', function() {
        lfo.frequency.setValueAtTime(getVal('lfo-rate'), audioCtx.currentTime);
    });
    document.getElementById('lfo-depth').addEventListener('input', function() {
        if (document.getElementById('lfo-toggle').checked) {
            lfoGain.gain.setValueAtTime(getVal('lfo-depth'), audioCtx.currentTime);
        }
    });

    // ── ADSR helper ─────────────────────────────────────────────────
    function applyADSR(gainNode, peakLevel) {
        const now = audioCtx.currentTime;
        const a = getVal('attack');
        const d = getVal('decay');
        const s = getVal('sustain');

        gainNode.gain.cancelScheduledValues(now);
        gainNode.gain.setValueAtTime(0.0001, now);
        // Attack: ramp up to peak
        gainNode.gain.linearRampToValueAtTime(peakLevel, now + a);
        // Decay: ramp down to sustain level
        gainNode.gain.linearRampToValueAtTime(Math.max(peakLevel * s, 0.0001), now + a + d);
    }

    function applyRelease(gainNode) {
        const now = audioCtx.currentTime;
        const r = getVal('release');
        gainNode.gain.cancelScheduledValues(now);
        gainNode.gain.setValueAtTime(gainNode.gain.value, now);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, now + r);
        return r;
    }

    // ── keyDown / keyUp ─────────────────────────────────────────────
    function keyDown(event) {
        if (audioCtx.state === 'suspended') audioCtx.resume();
        const key = (event.detail || event.which).toString();
        if (keyboardFrequencyMap[key] && !activeOscillators[key]) {
            playNote(key);
        }
    }

    function keyUp(event) {
        const key = (event.detail || event.which).toString();
        if (activeOscillators[key]) {
            const entry = activeOscillators[key];
            const r = applyRelease(entry.noteGain);

            // Stop all oscillators after release
            entry.oscillators.forEach(function(osc) {
                osc.stop(audioCtx.currentTime + r);
            });

            if (Object.keys(activeOscillators).length <= 1) {
                document.body.style.backgroundColor = "white";
            }

            delete activeOscillators[key];
        }
    }

    // ── playNote dispatcher ─────────────────────────────────────────
    function playNote(key) {
        const mode = getStr('synth-mode');
        const freq = keyboardFrequencyMap[key];
        const waveform = getStr('waveform');

        document.body.style.backgroundColor = `hsl(${key * 2}, 70%, 80%)`;

        if (mode === 'additive') {
            playAdditive(key, freq, waveform);
        } else if (mode === 'am') {
            playAM(key, freq, waveform);
        } else if (mode === 'fm') {
            playFM(key, freq, waveform);
        }
    }

    // ── Additive synthesis ──────────────────────────────────────────
    function playAdditive(key, freq, waveform) {
        const numPartials = getVal('partials');
        const noteGain = audioCtx.createGain();
        noteGain.connect(globalGain);

        const oscillators = [];
        const gains = [];

        // Each partial has amplitude 1/i. Sum of all = harmonic series partial sum.
        // We set noteGain peak = 0.5 / harmonicSum so total output stays under 0.5.
        var harmonicSum = 0;
        for (var j = 1; j <= numPartials; j++) { harmonicSum += 1 / j; }

        for (var i = 1; i <= numPartials; i++) {
            var osc = audioCtx.createOscillator();
            var partialGain = audioCtx.createGain();

            osc.type = waveform;
            osc.frequency.setValueAtTime(freq * i, audioCtx.currentTime);

            // Amplitude decreases with harmonic number: 1/i
            partialGain.gain.setValueAtTime(1 / i, audioCtx.currentTime);

            osc.connect(partialGain);
            partialGain.connect(noteGain);

            osc.start();
            oscillators.push(osc);
            gains.push(partialGain);
        }

        // ADSR on the shared noteGain — peak safely scaled to avoid clipping
        applyADSR(noteGain, 0.5 / harmonicSum);

        activeOscillators[key] = { oscillators: oscillators, gains: gains, noteGain: noteGain };
    }

    // ── AM synthesis ────────────────────────────────────────────────
    function playAM(key, freq, waveform) {
        const modFreq = getVal('mod-freq');
        const modDepth = getVal('mod-depth') / 1000; // normalize 0-1

        // Carrier oscillator
        const carrier = audioCtx.createOscillator();
        carrier.type = waveform;
        carrier.frequency.setValueAtTime(freq, audioCtx.currentTime);

        // Note gain (ADSR envelope target)
        const noteGain = audioCtx.createGain();

        // AM: modulator controls carrier amplitude
        // carrier -> carrierAmpGain -> noteGain -> globalGain
        // modulator -> modGainNode -> carrierAmpGain.gain
        const carrierAmpGain = audioCtx.createGain();
        carrierAmpGain.gain.setValueAtTime(1.0 - modDepth, audioCtx.currentTime); // DC offset

        const modulator = audioCtx.createOscillator();
        modulator.type = 'sine';
        modulator.frequency.setValueAtTime(modFreq, audioCtx.currentTime);

        const modGainNode = audioCtx.createGain();
        modGainNode.gain.setValueAtTime(modDepth, audioCtx.currentTime);

        modulator.connect(modGainNode);
        modGainNode.connect(carrierAmpGain.gain);

        carrier.connect(carrierAmpGain);
        carrierAmpGain.connect(noteGain);
        noteGain.connect(globalGain);

        applyADSR(noteGain, 0.5);

        carrier.start();
        modulator.start();

        activeOscillators[key] = { oscillators: [carrier, modulator], gains: [carrierAmpGain, modGainNode], noteGain: noteGain };
    }

    // ── FM synthesis ────────────────────────────────────────────────
    function playFM(key, freq, waveform) {
        const modFreq = getVal('mod-freq');
        const modDepthHz = getVal('mod-depth'); // in Hz — controls frequency deviation

        // Carrier oscillator
        const carrier = audioCtx.createOscillator();
        carrier.type = waveform;
        carrier.frequency.setValueAtTime(freq, audioCtx.currentTime);

        // Note gain (ADSR envelope target)
        const noteGain = audioCtx.createGain();

        // FM: modulator -> modDepthGain -> carrier.frequency
        const modulator = audioCtx.createOscillator();
        modulator.type = 'sine';
        modulator.frequency.setValueAtTime(modFreq, audioCtx.currentTime);

        const modDepthGain = audioCtx.createGain();
        modDepthGain.gain.setValueAtTime(modDepthHz, audioCtx.currentTime);

        modulator.connect(modDepthGain);
        modDepthGain.connect(carrier.frequency); // modulates carrier frequency

        carrier.connect(noteGain);
        noteGain.connect(globalGain);

        applyADSR(noteGain, 0.5);

        carrier.start();
        modulator.start();

        activeOscillators[key] = { oscillators: [carrier, modulator], gains: [modDepthGain], noteGain: noteGain };
    }

});
