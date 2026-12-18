"""Package the built extension with stable order and timestamps."""

from functools import partial
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

dist = Path(__file__).resolve().parent.parent / "dist"
extension = dist / "extension"


def add_file(archive: ZipFile, path: Path, root: Path) -> None:
    """Archive one regular file with normalized metadata."""
    if not path.is_file():
        return
    info = ZipInfo(path.relative_to(root).as_posix(), (1980, 1, 1, 0, 0, 0))
    info.compress_type = ZIP_DEFLATED
    info.external_attr = 0o100644 << 16
    archive.writestr(info, path.read_bytes())


with ZipFile(dist / "passmesh-extension.zip", "w", compression=ZIP_DEFLATED) as archive:
    paths = sorted(extension.rglob("*"))
    list(map(partial(add_file, archive, root=extension), paths))
