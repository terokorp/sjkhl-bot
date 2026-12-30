"""Read one LittleFS asset over USB, e.g. --port COM8 /patterns/blink.txt."""
import argparse
from pathlib import Path
import re
import zlib

from upload_data import expect


def read_line(port):
    line = port.readline()
    if not line.endswith(b"\n"):
        raise TimeoutError("Incomplete download. Reset the board and retry.")
    if line.strip() == b"ERROR":
        raise ValueError("Download rejected. Check firmware, filename and LittleFS.")
    return line.rstrip(b"\r\n")


def download(port, path):
    port.write(f"AT+DOWNLOAD={path}\n".encode("ascii"))
    header = re.fullmatch(rb"\+DOWNLOAD:([0-9]{1,4})", read_line(port))
    if not header or int(header[1]) > 8192:
        raise ValueError("Invalid download size")
    size = int(header[1])
    data = bytearray()
    while len(data) < size:
        line = read_line(port)
        if len(line) != 2 * min(96, size - len(data)) or not re.fullmatch(rb"[0-9a-f]+", line):
            raise ValueError("Invalid download chunk")
        data.extend(bytes.fromhex(line.decode("ascii")))
    if read_line(port) != f"+CRC32:{zlib.crc32(data):08x}".encode("ascii"):
        raise ValueError("Download checksum mismatch")
    expect(port, b"OK")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True)
    parser.add_argument("path", help="/cert.pem, /patterns/README.md or /patterns/<name>.txt")
    parser.add_argument("-o", "--output", type=Path, help="New file (default: remote basename)")
    args = parser.parse_args()
    if args.path not in ("/cert.pem", "/patterns/README.md") and not re.fullmatch(
        r"/patterns/[A-Za-z0-9_-]{1,32}\.txt", args.path
    ):
        parser.error("Unsupported asset path")
    target = args.output or Path(Path(args.path).name)
    if target.exists():
        parser.error(f"{target} already exists. Choose a new filename with -o.")
    try:
        import serial
    except ImportError:
        parser.error("Install pyserial with python -m pip install pyserial")
    try:
        with serial.Serial(args.port, 115200, timeout=1, write_timeout=5) as port:
            print("Press RESET if the board did not restart automatically.", flush=True)
            expect(port, b"Send AT+CONFIG", 30)
            port.write(b"AT+CONFIG\n")
            expect(port, b"OK")
            try:
                data = download(port, args.path)
                with target.open("xb") as output:
                    output.write(data)
                print(f"Saved {len(data)} bytes to {target} (CRC32 verified)")
            finally:
                port.write(b"AT+RST\n")
                expect(port, b"OK")
    except (OSError, ValueError) as error:
        parser.exit(1, f"Serial download session failed: {error}\n")


if __name__ == "__main__":
    main()
