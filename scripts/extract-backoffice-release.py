"""Extract the single expected ZIP member and its bounded regular-file tar payload."""

import gzip
import io
import re
import sys
import tarfile
import zipfile
from pathlib import Path

MAX_ARCHIVE = 50_000_000
MAX_TAR = 40_000_000
MAX_FILE = 10_000_000
MAX_MANIFEST = 200_000
MAX_MEMBERS = 600
ROOT_FILES = {"manifest.json", "worker.js", "package.json", "package-lock.json", "wrangler.jsonc"}
SAFE_SEGMENT = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*")


def extract(zip_path, target, destination):
    with zipfile.ZipFile(zip_path) as archive:
        entries = archive.infolist()
        if len(entries) != 1:
            raise ValueError("Unexpected ZIP members")
        member = entries[0]
        file_type = (member.external_attr >> 16) & 0o170000
        if (
            member.filename != f"backoffice-{target}.tar.gz"
            or file_type not in (0, 0o100000)
            or member.is_dir()
            or not 0 < member.file_size <= MAX_ARCHIVE
        ):
            raise ValueError("Unexpected ZIP member")
        with archive.open(member) as compressed, gzip.GzipFile(fileobj=compressed) as stream:
            tar_bytes = stream.read(MAX_TAR + 1)
            if len(tar_bytes) > MAX_TAR:
                raise ValueError("Expanded archive is too large")

    seen = set()
    with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:") as archive:
        for member in archive:
            name = member.name.removeprefix("./")
            if name in seen or len(seen) >= MAX_MEMBERS:
                raise ValueError("Duplicate or excess tar members")
            seen.add(name)
            if name in (".", "") and member.isdir() and member.size == 0:
                continue
            parts = name.split("/")
            if not all(SAFE_SEGMENT.fullmatch(part) for part in parts):
                raise ValueError("Unsafe tar member")
            path = destination.joinpath(*parts)
            if member.isdir() and member.size == 0 and parts[0] == "dist":
                path.mkdir(parents=True, exist_ok=True)
                continue
            limit = MAX_MANIFEST if name == "manifest.json" else MAX_FILE
            if (
                member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE)
                or member.issparse()
                or not 0 <= member.size <= limit
                or (name not in ROOT_FILES and not (parts[0] == "dist" and len(parts) > 1))
            ):
                raise ValueError("Unexpected tar member")
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as output, archive.extractfile(member) as source:
                output.write(source.read())


if __name__ == "__main__":
    try:
        extract(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]))
    except (OSError, ValueError, EOFError, tarfile.TarError, zipfile.BadZipFile):
        sys.exit("Invalid Backoffice archive")
