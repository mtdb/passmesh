"""Package the built extension with stable order and timestamps."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

dist = Path(__file__).resolve().parent.parent / "dist"
extension = dist / "extension"
with ZipFile(dist / "passmesh-extension.zip", "w", compression=ZIP_DEFLATED) as archive:
    for path in sorted(extension.rglob("*")):
        if path.is_file():
            info = ZipInfo(path.relative_to(extension).as_posix(), (1980, 1, 1, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, path.read_bytes())
