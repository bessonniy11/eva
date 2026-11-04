"""Test command grammar and live Russian Vosk with optional generated WAVs."""
import importlib.util
import os
import pathlib
import sys
import unittest
import wave

filename = pathlib.Path(__file__).with_name("voice-stop.py")
spec = importlib.util.spec_from_file_location("eva_voice_stop", filename)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class DetectorTests(unittest.TestCase):
    def test_bare_and_named_commands(self):
        self.assertEqual(module.detect_stop("Ева, стоп!", "ева"), "named")
        self.assertEqual(module.detect_stop("Стоп", "ева"), "bare")
        self.assertEqual(module.detect_stop("Хватит", "ева"), "bare")
        self.assertEqual(module.detect_stop("Ева, подожди", "ева"), "named")
        self.assertIsNone(module.detect_stop("где оставила ключи", "ева"))
        self.assertIsNone(module.detect_stop("я говорю стоп и продолжаю", "ева"))
        self.assertIsNone(module.detect_stop("Ева, как дела", "ева"))

    def test_confirmation_rejects_noise_and_low_confidence(self):
        good = {"text": "ева стоп", "result": [
            {"word": "ева", "conf": 0.95},
            {"word": "стоп", "conf": 0.96},
        ]}
        self.assertEqual(module.is_confirmed(good, "ева"), "named")
        self.assertIsNone(module.is_confirmed(
            {"text": "ева стоп", "result": [
                {"word": "ева", "conf": 0.61}, {"word": "стоп", "conf": 0.99}
            ]}, "ева"))
        self.assertIsNone(module.is_confirmed(
            {"text": "стоп", "result": [{"word": "стоп", "conf": 0.67}]}, "ева"))
        self.assertEqual(module.is_confirmed(
            {"text": "стоп", "result": [{"word": "стоп", "conf": 0.98}]}, "ева"), "bare")
        self.assertIsNone(module.is_confirmed(
            {"text": "я сказала стоп", "result": [
                {"word": x, "conf": 0.99} for x in ("я", "сказала", "стоп")
            ]}, "ева"))
        self.assertEqual(module.is_confirmed(
            {"text": "стоп", "result": [{"word": "стоп", "conf": 0.79}]},
            "ева"), "bare")
        self.assertEqual(module.is_confirmed(
            {"text": "ну ева стоп", "result": [
                {"word": word, "conf": 0.73} for word in ("ну", "ева", "стоп")
            ]}, "ева"), "named")

    def test_streaming_frames_with_real_model(self):
        folder = os.environ.get("EVA_TEST_AUDIO_DIR")
        if not folder:
            self.skipTest("No WAV input")
        from vosk import Model, SetLogLevel
        SetLogLevel(-1)
        model = Model(str(filename.parent.parent / "assets/models/vosk-model-small-ru-0.22"))
        for name, expectation in (("eva-stop.wav", "named"),
                                  ("stop.wav", "bare"),
                                  ("ordinary.wav", None),
                                  ("khvatit.wav", "bare"),
                                  ("eva-podozhdi.wav", "named"),
                                  ("quote.wav", None)):
            audio = pathlib.Path(folder) / name
            if not audio.exists():
                continue
            with wave.open(str(audio), "rb") as wav:
                self.assertEqual(wav.getframerate(), 16000)
                self.assertEqual(wav.getnchannels(), 1)
                pcm = wav.readframes(wav.getnframes())
            detector = module.StopRecognizer(model, "ева")
            found = []
            for index in range(0, len(pcm), 960):
                event = detector.feed(pcm[index:index + 960])
                if event:
                    found.append(event)
            print("VOICE_TEST", name, found)
            accepted = [mode for mode in found if mode in ("named", "bare")]
            self.assertEqual(accepted[0] if accepted else None, expectation)

    def test_stop_after_unrelated_speech_does_not_require_long_silence(self):
        folder = os.environ.get("EVA_TEST_AUDIO_DIR")
        if not folder:
            self.skipTest("No WAV input")
        from vosk import Model, SetLogLevel
        SetLogLevel(-1)
        model = Model(str(filename.parent.parent / "assets/models/vosk-model-small-ru-0.22"))
        def read_audio(name):
            with wave.open(str(pathlib.Path(folder) / name), "rb") as wav:
                return wav.readframes(wav.getnframes())
        pcm = read_audio("ordinary.wav") + (b"\x00\x00" * 16_000) + read_audio("eva-stop.wav")
        detector = module.StopRecognizer(model, "ева")
        heard = []
        for offset in range(0, len(pcm), 960):
            found = detector.feed(pcm[offset:offset+960])
            if found in ("named", "bare"):
                heard.append(found)
        self.assertIn("named", heard)


if __name__ == "__main__":
    unittest.main()
