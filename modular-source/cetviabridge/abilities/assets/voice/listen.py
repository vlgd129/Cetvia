"""录一段系统声音（WASAPI loopback）并转成文字。

用法：python listen.py <秒数> [--wav 输出.wav] [--model small]
输出：第一行 TEXT: <识别文本>，后面是状态信息。
"""
import sys, os, subprocess, wave, struct, json
import tempfile
import pyaudiowpatch as pyaudio

args = sys.argv[1:]
seconds = 6.0
wav_out = os.path.join(tempfile.gettempdir(), f"cetvia-listen-{os.getpid()}.wav")
model_size = os.environ.get("WHISPER_MODEL", "small")
i = 0
while i < len(args):
    a = args[i]
    if a == "--wav":
        wav_out = args[i + 1]; i += 2
    elif a == "--model":
        model_size = args[i + 1]; i += 2
    elif a == "--seconds":
        seconds = float(args[i + 1]); i += 2
    else:
        try:
            seconds = float(a)
        except ValueError:
            pass
        i += 1

FFMPEG = os.environ.get("CETVIA_FFMPEG", "ffmpeg")
raw_path = wav_out.replace(".wav", ".raw.wav")
mp3_path = wav_out.replace(".wav", ".16k.wav")

def capture(sec, path):
    p = pyaudio.PyAudio()
    try:
        wasapi = p.get_host_api_info_by_type(pyaudio.paWASAPI)
        dev = p.get_device_info_by_index(wasapi["defaultOutputDevice"])
        if not dev.get("isLoopbackDevice"):
            for loop in p.get_loopback_device_info_generator():
                if dev["name"] in loop["name"]:
                    dev = loop
                    break
        rate = int(dev["defaultSampleRate"]); channels = int(dev["maxInputChannels"])
        stream = p.open(format=pyaudio.paInt16, channels=channels, rate=rate,
                        frames_per_buffer=1024, input=True, input_device_index=dev["index"])
        frames = []; peak = 0
        for _ in range(int(rate / 1024 * sec)):
            data = stream.read(1024, exception_on_overflow=False)
            frames.append(data)
            for k in range(0, len(data), 2):
                v = struct.unpack_from("<h", data, k)[0]
                peak = max(peak, abs(v))
        stream.stop_stream(); stream.close()
        with wave.open(path, "wb") as w:
            w.setnchannels(channels); w.setsampwidth(2); w.setframerate(rate)
            w.writeframes(b"".join(frames))
        return dev["name"], rate, channels, peak
    finally:
        p.terminate()

name, rate, ch, peak = capture(seconds, raw_path)
print(f"capture: {name} {rate}Hz {ch}ch peak={peak}", file=sys.stderr)

subprocess.run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-i", raw_path,
                "-ac", "1", "-ar", "16000", mp3_path], check=True)
os.remove(raw_path)

if peak < 30:
    print("TEXT: （那几秒几乎没有声音）")
    sys.exit(0)

from faster_whisper import WhisperModel
model = WhisperModel(model_size, device="cpu", compute_type="int8")
# 中文要点：给简体中文的 initial_prompt（压住繁体输出）、关掉跨段条件（减少幻觉拼接）、beam 5 提准。
segments, info = model.transcribe(
    mp3_path,
    language="zh",
    beam_size=5,
    vad_filter=True,
    condition_on_previous_text=False,
    initial_prompt="以下是普通话的句子，请用简体中文输出。",
)
text = "".join(s.text for s in segments).strip()
# 仍然可能夹繁体，统一转简体
try:
    from opencc import OpenCC
    text = OpenCC("t2s").convert(text)
except Exception as e:
    print(f"opencc unavailable: {e}", file=sys.stderr)
print(f"lang={info.language} dur={info.duration:.1f}s", file=sys.stderr)
print(f"TEXT: {text if text else '（没听清）'}")
