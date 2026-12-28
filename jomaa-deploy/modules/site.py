"""Validate one site's assets and publish its hostname through the site map."""
from __future__ import annotations

import re
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

from modules.base import Module
from modules.declarations import hostname, local_url
from modules.fingerprint import git_object
from modules.runtime import Context
from modules.service import Service
from outcomes import Phase, Status


class Assets(HTMLParser):
    """The src attributes of a page, and href attributes of its <link> elements."""

    def __init__(self) -> None:
        super().__init__()
        self.references: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        for name, value in attrs:
            if value is not None and (name == "src" or (name == "href" and tag == "link")):
                self.references.append(value)


def local_assets(page: str) -> list[str]:
    """Relative paths a page references, without absolute, root-relative, scheme or host references."""
    parser = Assets()
    parser.feed(page)
    parser.close()
    paths = []
    for reference in parser.references:
        parts = urlsplit(reference.strip())
        if not (parts.scheme or parts.netloc or parts.path.startswith("/") or not parts.path):
            paths.append(unquote(parts.path))
    return paths


class StaticSite(Module):
    """One hostname directory served by the static-pages service through the site map."""

    kind = "StaticSite"
    phase = Phase.SITES
    keys = ("name", "origin")
    # The name is the folder name; build() checks that it is a hostname.
    name_pattern = re.compile(r"[^./][^/]*")

    def __init__(self, directory: str, declaration: object, root: Path | None = None,
                 parent: Module | None = None):
        super().__init__(directory, declaration, root)
        self.parent = parent

    @classmethod
    def discover(cls, parent: Service) -> list[StaticSite]:
        """A site for every direct subdirectory of the parent named like a hostname."""
        assert parent.root is not None
        sites = []
        for folder in sorted((parent.root / parent.directory).iterdir()):
            if folder.name.startswith(".") or "." not in folder.name or not (folder.is_dir() or folder.is_symlink()):
                continue
            sites.append(cls(parent.directory, {"name": folder.name, "origin": parent.origin}, parent.root, parent))
        return sites

    def validate(self) -> None:
        super().validate()
        local_url(self.declaration["origin"], ("http", "https"))

    def paths(self) -> list[str]:
        return [f"{self.directory}/{self.name}"]

    def objects(self, repo: Path, sha: str) -> dict[str, str]:
        return {path: git_object(repo, sha, path) for path in self.paths()}

    def check_job(self) -> str | None:
        return self.parent.check_job() if self.parent is not None else None

    @property
    def route_priority(self) -> int:
        return 1

    def routes(self) -> list[dict]:
        return [{"hostname": self.name, "probes": None, "origin": self.declaration["origin"]}]

    def folder(self, release: Path) -> Path:
        return release / self.directory / self.name

    def build(self, ctx: Context, release: Path) -> None:
        hostname(self.name)
        folder = self.folder(release)
        if folder.is_symlink():
            raise ValueError(f"site directory cannot be a symlink: {self.name}")
        index = folder / "index.html"
        if not index.is_file() or not index.resolve().is_relative_to(folder.resolve()):
            raise ValueError(f"site needs an index.html inside its folder: {self.name}")
        missing = [path for path in local_assets(index.read_text(encoding="utf-8", errors="replace"))
                   if not (folder / path).exists() or not (folder / path).resolve().is_relative_to(folder.resolve())]
        if missing:
            raise ValueError(f"index.html of {self.name} references assets missing from its folder: "
                             + ", ".join(missing))

    def snapshot(self, ctx: Context) -> dict:
        """The site's directory in the site map, or None."""
        return {"site": ctx.sites.load().get(self.name)}

    def activate(self, ctx: Context, release: Path) -> None:
        ctx.sites.set(self.name, self.folder(release))

    def verify(self, ctx: Context) -> bool:
        """The static server answers / for the site's host with the bytes of the release's index.html."""
        served = ctx.fetch({"url": self.declaration["origin"] + "/", "host": self.name})
        return served is not None and served == (self.folder(ctx.release) / "index.html").read_bytes()

    def rollback(self, ctx: Context, snapshot: dict) -> str:
        ctx.sites.set(self.name, Path(snapshot["site"]) if snapshot["site"] is not None else None)
        return Status.FAILED

    def remove(self, ctx: Context, record: dict) -> None:
        ctx.sites.set(record["name"], None)
