#!/usr/bin/env python3
"""Offline Russian voice-stop recognizer for EVA Windows.

The Electron renderer owns the microphone. This sidecar receives 16 kHz mono
signed-16 PCM chunks via a length-prefixed stdin pipe; it NEVER opens a device,
records files, contacts the network or prints speech. It emits JSON events on
stdout. A fast limited grammar finds candidates, but an independent full-vocab
recognizer must confirm them before EVA stops speaking.
"""
import argparse
from array import array
from collections import deque
import json
import math
import os
import re
import struct
import sys

from vosk import KaldiRecognizer, Model, SetLogLevel

SetLogLevel(-1)
STOP_WORDS = {"стоп", "хватит", "подожди"}


def normalized_words(text):
    return re.findall(r"[а-яёa-z]+", text.casefold())


def detect_stop(text, wake_word):
    words = normalized_words(text)
    if words and words[-1] in STOP_WORDS:
        if len(words) >= 2 and words[-2] == wake_word:
            return "named"
        if len(words) == 1:
            return "bare"
    return None


def is_confirmed(response, wake_word):
    words = normalized_words(response.get("text", ""))
    details = response.get("result") or []
    if len(words) != len(details) or not words:
        return None
    if not all(row.get("word", "").casefold() == word
               for row, word in zip(details, words)):
        return None
    mode = detect_stop(response.get("text", ""), wake_word)
    if not mode:
        return None
    required = details[-2:] if mode == "named" else details[-1:]
    # Unrestricted Russian Vosk is much less confident with a real microphone
    # and Windows noise suppression than with a synthetic WAV. These scores
    # are combined with an independent, stable command-only hypothesis and
    # a real microphone-energy check, never used by themselves.
    minimum = 0.67 if mode == "named" else 0.72
    if any(not isinstance(item.get("conf"), (float, int)) or
           item["conf"] < minimum for item in required):
        return None
    # An isolated stop or a name+stop must be the complete utterance.
    # Ignore "я сказал стоп" from other people/background audio.
    if mode == "named" and len(words) == 3 and words[0] in {"эй", "ну", "слушай"}:
        return mode
    if len(words) != (2 if mode == "named" else 1):
        return None
    return mode


def pcm_rms(chunk):
    samples = array("h")
    samples.frombytes(chunk)
    if not samples:
        return 0.0
    return math.sqrt(sum(int(sample) * int(sample) for sample in samples) /
                     len(samples)) / 32768.0


class StopRecognizer:
    def __init__(self, model, wake_word):
        self.wake = wake_word.casefold()
        vocabulary = [f"{self.wake} {word}" for word in STOP_WORDS]
        vocabulary += list(STOP_WORDS) + ["[unk]"]
        self.quick = KaldiRecognizer(model, 16000,
                                     json.dumps(vocabulary, ensure_ascii=False))
        self.confirm = KaldiRecognizer(model, 16000)
        self.confirm.SetWords(True)
        self.audio = deque(maxlen=110)  # enough for a spoken name + command
        self.energy = deque(maxlen=32)
        self.candidate = None
        self.streak = 0
        self.pending = None
        self.pending_samples = 0
        self.samples_seen = 0
        self.cooldown_until_sample = 0
        self.last_rejection = "Unconfirmed"

    def reset(self):
        self.quick.Reset()
        self.audio.clear()
        self.energy.clear()
        self.candidate = None
        self.streak = 0
        self.pending = None
        self.pending_samples = 0
        self.samples_seen = 0
        self.cooldown_until_sample = 0

    def feed(self, chunk):
        self.samples_seen += len(chunk) // 2
        self.audio.append(chunk)
        self.energy.append(pcm_rms(chunk))
        completed = self.quick.AcceptWaveform(chunk)
        obj = json.loads(self.quick.Result() if completed else self.quick.PartialResult())
        candidate = detect_stop(obj.get("text" if completed else "partial", ""),
                                self.wake)
        if self.pending is None:
            if candidate != self.candidate:
                self.candidate = candidate
                self.streak = 1 if candidate else 0
            elif candidate:
                self.streak += 1
            if candidate and (completed or self.streak >= 3):
                self.pending = candidate
                self.pending_samples = 0
        else:
            self.pending_samples += len(chunk) // 2
        # A partial hypothesis can spell "сто" as "стоп" before the final
        # consonant is recorded. Wait for ~350 ms of extra PCM before verifying.
        if self.pending is None or self.pending_samples < 5_600:
            return None
        # Use AUDIO timestamps, not CPU/wall time. Decode may run faster than
        # real time in tests or slower than real time on an older computer.
        if self.samples_seen < self.cooldown_until_sample:
            return None
        self.cooldown_until_sample = self.samples_seen + 17_600
        pending = self.pending
        # Recognition of continuous input can include words spoken several
        # seconds BEFORE "Стоп", which made a perfectly good command fail our
        # exact-phrase validation. Confirm only the RECENT end of the command.
        recent = b"".join(self.audio)
        voice_energy = max(self.energy, default=0.0)
        verified = None
        reason = "DifferentWords"
        if voice_energy >= 0.008:
            for seconds in ((2.1, 1.2) if pending == "named" else (1.4, 0.85)):
                data = recent[-int(32000 * seconds):]
                self.confirm.Reset()
                self.confirm.AcceptWaveform(data)
                result = json.loads(self.confirm.FinalResult())
                verified = is_confirmed(result, self.wake)
                if verified:
                    break
                words = normalized_words(result.get("text", ""))
                if len(words) >= 3 and detect_stop(result.get("text", ""), self.wake) is None:
                    reason = "OtherSpeech"
                    break
                if detect_stop(result.get("text", ""), self.wake):
                    reason = "LowConfidence"
                elif not words:
                    reason = "NoWords"
        else:
            reason = "LowSignal"
        pending = self.pending
        self.quick.Reset()
        self.candidate = None
        self.streak = 0
        self.pending = None
        self.pending_samples = 0
        if verified == pending or (pending == "named" and verified == "bare"):
            self.audio.clear()
            self.energy.clear()
            return verified
        self.audio.clear()
        self.energy.clear()
        self.last_rejection = reason
        return "rejected"


def read_exact(reader, amount):
    result = bytearray()
    while len(result) < amount:
        chunk = reader.read(amount - len(result))
        if not chunk:
            return None
        result.extend(chunk)
    return bytes(result)


def send(event, **fields):
    print(json.dumps({"type": event, **fields}, ensure_ascii=False), flush=True)


def serve(model_path, wake_word):
    model = Model(model_path)
    recognizer = StopRecognizer(model, wake_word)
    send("ready")
    reader = sys.stdin.buffer
    while True:
        header = read_exact(reader, 4)
        if header is None:
            break
        length = struct.unpack("<I", header)[0]
        if length == 0:
            recognizer.reset()
            continue
        if length < 2 or length > 32000 or length % 2:
            raise ValueError("Invalid audio frame length")
        pcm = read_exact(reader, length)
        if pcm is None:
            break
        mode = recognizer.feed(pcm)
        if mode in ("bare", "named"):
            send("stop", mode=mode)
        elif mode == "rejected":
            send("rejected", reason=recognizer.last_rejection)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--wake", default="ева")
    args = parser.parse_args()
    if not re.fullmatch(r"[а-яёa-z]{2,30}", args.wake.casefold()):
        raise ValueError("Invalid wake word")
    if sys.platform == "win32":
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    try:
        serve(args.model, args.wake)
    except Exception as exc:
        send("error", reason=type(exc).__name__)
        raise


if __name__ == "__main__":
    main()
