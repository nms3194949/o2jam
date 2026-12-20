#!/usr/bin/env python3
"""Stamp index.html after changing CSS/JS (run from the repo root):

    python3 tools/stamp-versions.py 20261221-1

- every local css/… and js/… link in index.html gets ?v=<first 10 hex of the
  file's SHA-1>, so a browser re-downloads only the files that really
  changed (unchanged files keep their address and stay cached);
- <meta name="o2jam-build"> gets the build number given, which is what the
  「有新版本」 check compares and what this README calls the version.
The sprite CSS address in <meta name="o2jam-sprites"> is stamped the same
way. Files loaded from inside JS (img/bg/*.jpg, OpenCC) keep the version
written in that JS; change it by hand if those files change.
"""
import hashlib, pathlib, re, sys

root = pathlib.Path(__file__).resolve().parent.parent
index = root / "index.html"
if len(sys.argv) != 2 or not re.fullmatch(r"[0-9A-Za-z.-]+", sys.argv[1]):
    sys.exit("usage: python3 tools/stamp-versions.py <build, e.g. 20261221-1>")
build = sys.argv[1]
html = index.read_text(encoding="utf-8")

def stamp(m):
    path = m.group(2)
    f = root / path
    if not f.is_file():
        sys.exit("missing file: " + path)
    h = hashlib.sha1(f.read_bytes()).hexdigest()[:10]
    return m.group(1) + path + "?v=" + h + m.group(4)

html, n = re.subn(r'((?:src|href|content)=")((?:css|js)/[^"?]+\.(?:css|js))(\?v=[^"]*)?(")', stamp, html)
html, b = re.subn(r'(<meta name="o2jam-build" content=")[^"]*(")', r"\g<1>" + build + r"\2", html)
if b != 1:
    sys.exit('index.html has no <meta name="o2jam-build" content="…">')
index.write_text(html, encoding="utf-8")
print("stamped", n, "files, build", build)
