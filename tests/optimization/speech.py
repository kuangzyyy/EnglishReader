"""Benchmark optional offline voice candidates without modifying the application."""

import argparse
import ctypes
from ctypes import wintypes
from importlib.metadata import version
import json
from pathlib import Path
import subprocess
import sys
import time
import wave


SAMPLE = "Water. Schedule. Laboratory. A record. To record. The wind. Wind the clock."


class MemoryCounters(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("pageFaults", wintypes.DWORD)] + [
        (key, ctypes.c_size_t)
        for key in (
            "peak", "current", "peakPaged", "paged", "peakNonPaged", "nonPaged",
            "pageFile", "peakPageFile",
        )
    ]


kernel = ctypes.WinDLL("kernel32", use_last_error=True)
kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel.OpenProcess.restype = wintypes.HANDLE
kernel.CloseHandle.argtypes = [wintypes.HANDLE]
kernel.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
psapi = ctypes.WinDLL("psapi", use_last_error=True)
psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(MemoryCounters), wintypes.DWORD]


def measure(command, output, *, text=None, cwd=None):
    counter = MemoryCounters()
    counter.size = ctypes.sizeof(counter)
    start = time.perf_counter()
    process = subprocess.Popen(
        command, cwd=cwd, stdin=subprocess.PIPE if text else None,
        stdout=subprocess.DEVNULL,
    )
    handle = kernel.OpenProcess(0x0410, False, process.pid)
    peak = 0
    try:
        if text:
            process.stdin.write(text.encode("utf-8"))
            process.stdin.close()
        while True:
            if handle and psapi.GetProcessMemoryInfo(handle, ctypes.byref(counter), counter.size):
                peak = max(peak, counter.peak)
            if process.poll() is not None:
                break
            if time.perf_counter() - start > 60:
                process.kill()
                process.wait()
                raise TimeoutError("Offline synthesis did not finish")
            time.sleep(0.005)
        elapsed = time.perf_counter() - start
        times = [wintypes.FILETIME() for _ in range(4)]
        cpu = (
            sum((t.dwHighDateTime << 32) + t.dwLowDateTime for t in times[2:]) / 10_000_000
            if handle and kernel.GetProcessTimes(handle, *(ctypes.byref(t) for t in times))
            else None
        )
    finally:
        if handle:
            kernel.CloseHandle(handle)
    if process.returncode:
        raise subprocess.CalledProcessError(process.returncode, command)
    with wave.open(str(output)) as audio:
        return {
            "wallMs": elapsed * 1000,
            "cpuMs": None if cpu is None else cpu * 1000,
            "peakWorkingSetBytes": peak or None,
            "audioSeconds": audio.getnframes() / audio.getframerate(),
            "waveBytes": output.stat().st_size,
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("models", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    speech = Path("resources/runtime/speech").resolve()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    results = {}
    for accent, model_name in (("gb", "en_GB-vctk-medium"), ("us", "en_US-libritts_r-medium")):
        file = output / f"espeak-{accent}.wav"
        results["espeak-" + accent] = measure(
            [str(speech / "espeak-ng.exe"), "--path=.", "-v", "en-" + accent, "-w", str(file), "--stdin"],
            file, text=SAMPLE, cwd=speech,
        )
        file = output / f"piper-{accent}.wav"
        model = args.models / (model_name + ".onnx")
        results["piper-" + accent] = {
            "model": model_name,
            "modelBytes": model.stat().st_size,
            **measure([sys.executable, "-m", "piper_tts", "-m", str(model), "-f", str(file)], file, text=SAMPLE),
        }
    report = {
        "sample": SAMPLE,
        "scope": "One offline synthesis per engine and accent, process startup through WAV file creation",
        "piperVersion": version("piper-tts"),
        "espeakResourceBytes": sum(path.stat().st_size for path in speech.rglob("*") if path.is_file()),
        "results": results,
    }
    (output / "speech.json").write_text(json.dumps(report, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
