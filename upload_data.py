"""Upload HacklabButtons/data without replacing the LittleFS filesystem."""
import argparse
from pathlib import Path
import re
import time
import zlib

DATA = Path(__file__).resolve().parent / "HacklabButtons" / "data"


def collect(root):
    files = []
    for source in sorted(root.rglob("*")):
        if source.is_symlink():
            raise ValueError(f"Refusing link: {source}")
        if not source.is_file():
            continue
        path = "/" + source.relative_to(root).as_posix()
        if path not in ("/cert.pem", "/patterns/README.md") and not re.fullmatch(
            r"/patterns/[A-Za-z0-9_-]{1,32}\.txt", path
        ):
            raise ValueError(f"Unsupported file: {path}")
        data = source.read_bytes()
        if not 1 <= len(data) <= 8192:
            raise ValueError(f"{path} must contain 1 to 8192 bytes")
        files.append((path, data))
    if not files:
        raise ValueError(f"No files in {root}")
    return files


def expect(port, reply, timeout=6):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        line = port.readline().strip()
        if line == reply or (reply == b"Send AT+CONFIG" and reply in line):
            return
        if line == b"ERROR":
            raise ValueError("Board rejected the command. Check firmware and LittleFS space.")
    raise TimeoutError(f"Timed out waiting for {reply.decode()}. Reset and retry.")


def upload(port, files):
    print("Press RESET on the board now if it did not restart automatically.", flush=True)
    expect(port, b"Send AT+CONFIG", 30)
    port.write(b"AT+CONFIG\n")
    expect(port, b"OK")
    for path, data in files:
        print(f"Uploading {path} ({len(data)} bytes)", flush=True)
        header = f"AT+UPLOAD={path},{len(data)},{zlib.crc32(data):08x}\n"
        port.write(header.encode("ascii"))
        for offset in range(0, len(data), 96):
            expect(port, b"+UPLOAD:READY")
            port.write(data[offset:offset+96].hex().encode("ascii") + b"\n")
        expect(port, b"OK")
    port.write(b"AT+RST\n")
    expect(port, b"OK")
    print("Files uploaded. Board restarting.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, help="Serial port, e.g. COM5")
    args = parser.parse_args()
    try:
        import serial
    except ImportError:
        parser.error("Install pyserial with python -m pip install pyserial")
    try:
        batch = collect(DATA)
        with serial.Serial(args.port, 115200, timeout=0.25, write_timeout=5) as device:
            upload(device, batch)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Upload failed: {error}\n")

