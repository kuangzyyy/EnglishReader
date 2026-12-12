"""Prepare offline dictionary and voice resources before a Windows desktop build."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

from build_dictionary import build


BASE = Path(__file__).resolve().parent
CACHE = BASE.parent / ".tmp" / "stage3"
RUNTIME = BASE / "runtime"
SNAPSHOT = BASE / "zhwiktionary-en-20261101.jsonl.gz"
SNAPSHOT_SHA = "b2d04a517caaf9b471beeed66c3387aabf4dae4393a755e280863baf80edc747"
SOURCES = {
    "cmudict.dict": (
        "https://raw.githubusercontent.com/cmusphinx/cmudict/74790861f652b15e4ac49015a90074ad62a27690/cmudict.dict",
        "81917843c7f44ce2b094ac63873c2c7a4cf802040792c455ba3ca406891c3d22",
    ),
    "cmudict-LICENSE.txt": (
        "https://raw.githubusercontent.com/cmusphinx/cmudict/74790861f652b15e4ac49015a90074ad62a27690/LICENSE",
        "bd4ce8e44170a5f9f481310ca85c51de3c4f851a65e679b40e603b143bd3542a",
    ),
    "omw-cmn-1.4.tar.xz": (
        "https://github.com/omwn/omw-data/releases/download/v1.4/omw-cmn-1.4.tar.xz",
        "a833665753011ec552cbb7143496fa711163dd05c024f01524df97321a269b67",
    ),
    "wordnet-full-3.0.tar.gz": (
        "https://wordnetcode.princeton.edu/3.0/WordNet-3.0.tar.gz",
        "640db279c949a88f61f851dd54ebbb22d003f8b90b85267042ef85a3781d3a52",
    ),
    "espeak-ng.msi": (
        "https://github.com/espeak-ng/espeak-ng/releases/download/1.52.0/espeak-ng.msi",
        "7f673c709ea5dd579d3b5ebb98688cc575328a6ab7438d2bc405b88cedaeafb9",
    ),
    "espeak-ng-source.tar.gz": (
        "https://codeload.github.com/espeak-ng/espeak-ng/tar.gz/4870adf",
        "0a25515fea5be0c0012bdd14cc69d2b3a0570205bfc25d7c7c5eb5b6dcd93ea3",
    ),
}
CEDICT_SHA = "9d0a4298c2fb70f2a6b2dcbfa5f9389628be79c42282f9e8511fc4201577b477"


def digest(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def verify(path, expected):
    if digest(path) != expected:
        raise ValueError(f"SHA-256 mismatch for {path.name}")
    return path


def asset(name):
    url, expected = SOURCES[name]
    target = CACHE / name
    if not target.exists():
        download = target.with_suffix(".download")
        subprocess.run([
            "curl.exe", "--fail", "--location", "--silent", "--show-error", "--retry", "2",
            "--connect-timeout", "20", "--max-time", "180", url, "--output", download,
        ], check=True)
        verify(download, expected).replace(target)
    return verify(target, expected)


def cmake():
    existing = shutil.which("cmake.exe")
    if existing:
        return Path(existing)
    local = CACHE / "cmake-tool" / "cmake" / "data" / "bin" / "cmake.exe"
    if not local.is_file():
        subprocess.run([
            sys.executable, "-m", "pip", "install", "--disable-pip-version-check",
            "--target", CACHE / "cmake-tool", "cmake==3.31.10",
        ], check=True)
    return local


def voice_program(source):
    parent = CACHE / "espeak-static"
    tree = parent / "espeak-ng-4870adf"
    if not (tree / "src" / "include" / "espeak" / "speak_lib.h").is_file():
        with tarfile.open(source) as archive:
            links = [item for item in archive.getmembers() if item.issym() or item.islnk()]
            archive.extractall(parent, (item for item in archive.getmembers() if item not in links), filter="data")
            for item in links:
                location = parent / item.name
                anchor = location.parent if item.issym() else parent
                target = (anchor / item.linkname).resolve()
                if not target.is_relative_to(parent.resolve()) or not location.resolve().is_relative_to(parent.resolve()):
                    raise ValueError("eSpeak archive link escapes its source directory")
                shutil.copyfile(target, location)
    compiled = CACHE / "espeak-cmake-build"
    tool = cmake()
    deps = tree / "cmake" / "deps.cmake"
    content = deps.read_text(encoding="utf-8")
    guard = "if (NOT USE_LIBSONIC)\n  set(HAVE_LIBSONIC OFF)\nelseif (SONIC_LIB AND SONIC_INC)"
    if guard not in content:
        original = "if (SONIC_LIB AND SONIC_INC)"
        if content.count(original) != 1:
            raise ValueError("Unexpected eSpeak dependency configuration")
        deps.write_text(content.replace(original, guard), encoding="utf-8")
    subprocess.run([
        tool, "-S", tree, "-B", compiled, "-G", "Visual Studio 17 2022", "-A", "x64",
        "-DCMAKE_POLICY_DEFAULT_CMP0091=NEW", "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded",
        "-DCMAKE_C_FLAGS=/utf-8", "-DCMAKE_CXX_FLAGS=/utf-8",
        "-DBUILD_SHARED_LIBS=OFF", "-DBUILD_TESTING=OFF", "-DUSE_MBROLA=OFF",
        "-DUSE_LIBSONIC=OFF", "-DUSE_LIBPCAUDIO=OFF", "-DUSE_ASYNC=OFF",
    ], check=True)
    log = CACHE / "espeak-build.log"
    with log.open("wb") as output:
        subprocess.run([
            tool, "--build", compiled, "--config", "Release", "--target", "espeak-ng-bin",
            "--parallel", str(min(os.cpu_count() or 2, 8)),
        ], check=True, stdout=output, stderr=subprocess.STDOUT)
    return compiled / "src" / "Release" / "espeak-ng.exe"


VOICE_DATA = (
    "en_dict", "intonations", "phondata", "phonindex", "phontab", "lang/gmw/en", "lang/gmw/en-US",
)


def prepare_voice(source, msi, speech, licenses):
    extracted = CACHE / "speech-extract"
    data = extracted / "eSpeak NG" / "espeak-ng-data"
    if not all((data / file).is_file() for file in VOICE_DATA):
        extracted.mkdir(exist_ok=True)
        subprocess.run([
            "msiexec.exe", "/a", msi, "/qn", "TARGETDIR=" + str(extracted),
        ], creationflags=subprocess.CREATE_NO_WINDOW, check=True)
    speech.mkdir(exist_ok=True)
    shutil.copyfile(voice_program(source), speech / "espeak-ng.exe")
    for name in VOICE_DATA:
        target = speech / "espeak-ng-data" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(data / name, target)
    waves = []
    for voice in ("en-gb", "en-us"):
        sample = subprocess.run(
            [speech / "espeak-ng.exe", "--path=.", "--stdout", "-v", voice, "--stdin"],
            input=b"water", stdout=subprocess.PIPE, cwd=speech, check=True,
            creationflags=subprocess.CREATE_NO_WINDOW,
        ).stdout
        if len(sample) <= 44 or sample[8:12] != b"WAVE":
            raise ValueError(f"Missing WAV output for {voice}")
        waves.append(sample)
    if waves[0] == waves[1]:
        raise ValueError("English pronunciation probe did not distinguish accent resources")
    with tarfile.open(source) as archive:
        for name in ("COPYING", "COPYING.APACHE", "COPYING.BSD2", "COPYING.UCD"):
            export_license(archive, "espeak-ng-4870adf/" + name, licenses / ("eSpeak-NG-" + name + ".txt"))
    shutil.copyfile(source, licenses / "espeak-ng-1.52.0-source.tar.gz")
    shutil.copyfile(__file__, licenses / "build-espeak-and-dictionary.py")


def export_license(archive, member, destination):
    with archive.extractfile(member) as source, destination.open("wb") as output:
        shutil.copyfileobj(source, output)


def prepare():
    if sys.platform != "win32":
        raise ValueError("Windows build resources require a Windows development environment")
    verify(SNAPSHOT, SNAPSHOT_SHA)
    cedict = verify(BASE / "cedict-20261209.txt.gz", CEDICT_SHA)
    paths = {name: asset(name) for name in SOURCES}
    documents = ("THIRD_PARTY.md", "enwiktionary-addenda.json", "build_dictionary.py", "prepare.py")
    identity = hashlib.sha256("".join(
        [SNAPSHOT_SHA, CEDICT_SHA, *(value[1] for value in SOURCES.values())]
        + [digest(BASE / name) for name in documents]
    ).encode()).hexdigest()
    stamp = CACHE / "resources.sha256"
    file = RUNTIME / "dictionary.sqlite3"
    speech = RUNTIME / "speech"
    licenses = RUNTIME / "licenses"
    if (stamp.is_file() and stamp.read_text() == identity and file.is_file()
        and (speech / "espeak-ng.exe").is_file()
        and all((speech / "espeak-ng-data" / name).is_file() for name in VOICE_DATA)
        and (licenses / "cmudict-LICENSE.txt").is_file()
        and (licenses / "espeak-ng-1.52.0-source.tar.gz").is_file()):
        print("Verified offline resources are already prepared.")
        return
    licenses.mkdir(parents=True, exist_ok=True)
    cow = paths["omw-cmn-1.4.tar.xz"]
    wordnet = paths["wordnet-full-3.0.tar.gz"]
    prepare_voice(paths["espeak-ng-source.tar.gz"], paths["espeak-ng.msi"], speech, licenses)
    build(file, SNAPSHOT, cow, wordnet, cedict, paths["cmudict.dict"], speech)
    with tarfile.open(cow) as archive:
        export_license(archive, "omw-cmn/LICENSE", licenses / "Chinese-Open-Wordnet.txt")
    with tarfile.open(wordnet) as archive:
        export_license(archive, "WordNet-3.0/LICENSE", licenses / "Princeton-WordNet.txt")
    shutil.copyfile(BASE / "THIRD_PARTY.md", licenses / "THIRD_PARTY.md")
    shutil.copyfile(BASE / "build_dictionary.py", licenses / "build_dictionary.py")
    shutil.copyfile(BASE / "enwiktionary-addenda.json", licenses / "enwiktionary-addenda.json")
    shutil.copyfile(paths["cmudict-LICENSE.txt"], licenses / "cmudict-LICENSE.txt")
    stamp.write_text(identity)


if __name__ == "__main__":
    CACHE.mkdir(parents=True, exist_ok=True)
    prepare()
