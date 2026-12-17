#!/usr/bin/env python3
"""make-books.py — generated test books for Grimmory: EPUB 3 files written here, with their own text
(no downloaded or copyrighted books). Usage: make-books.py DEST. Idempotent."""
import os, sys, zipfile, uuid

BOOKS = [
    ("IceSuite Test Author", "A Short Test Book", "en", 3),
    ("IceSuite Test Author", "A Longer Test Book", "en", 12),
    ("Lab Writer", "Series One: The First", "en", 2),
    ("Lab Writer", "Series One: The Second", "en", 2),
    ("Autor de Prueba", "Libro de Prueba", "es", 2),
]

def epub(path, author, title, lang, chapters):
    uid = str(uuid.uuid5(uuid.NAMESPACE_URL, f"icesuite-lab:{author}:{title}"))
    items, spine, nav = [], [], []
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(zipfile.ZipInfo("mimetype"), "application/epub+zip")
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        for i in range(1, chapters + 1):
            body = "".join(f"<p>{title}, chapter {i}, paragraph {p}: generated text for the IceSuite lab's reader tests.</p>" for p in range(1, 40))   # the title keeps each book's content unique (Grimmory fingerprints files)
            z.writestr(f"OEBPS/ch{i}.xhtml", f'<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xml:lang="{lang}"><head><title>Chapter {i}</title></head><body><h1>Chapter {i}</h1>{body}</body></html>')
            items.append(f'<item id="ch{i}" href="ch{i}.xhtml" media-type="application/xhtml+xml"/>')
            spine.append(f'<itemref idref="ch{i}"/>')
            nav.append(f'<li><a href="ch{i}.xhtml">Chapter {i}</a></li>')
        z.writestr("OEBPS/nav.xhtml", f'<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>{"".join(nav)}</ol></nav></body></html>')
        npts = "".join(f'<navPoint id="n{i}" playOrder="{i}"><navLabel><text>Chapter {i}</text></navLabel><content src="ch{i}.xhtml"/></navPoint>' for i in range(1, chapters + 1))
        z.writestr("OEBPS/toc.ncx", f'<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="urn:uuid:{uid}"/></head><docTitle><text>{title}</text></docTitle><navMap>{npts}</navMap></ncx>')
        z.writestr("OEBPS/content.opf", f'<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:{uid}</dc:identifier><dc:title>{title}</dc:title><dc:creator>{author}</dc:creator><dc:language>{lang}</dc:language><meta property="dcterms:modified">2026-12-17T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>{"".join(items)}</manifest><spine toc="ncx">{"".join(spine)}</spine></package>')

dest = sys.argv[1]
for author, title, lang, n in BOOKS:
    name = title.replace(":", " -")
    d = os.path.join(dest, author, name); os.makedirs(d, exist_ok=True)   # one folder per book: Grimmory groups similar names in a folder as formats of one book
    p = os.path.join(d, f"{name}.epub")
    if not os.path.exists(p):
        epub(p, author, title, lang, n)
print("make-books: test books in", dest)
