#!/usr/bin/env python3
"""Turn the club's old 200-game lists into one file for the Director Portal.

    python3 tools/clean_200_games.py "1979 to 1988.docx" "1989 to 1999.docx" "2000 TO 2013.docx" "200 GAMES Master.xlsx" games200.json

Then sign in as a manager, open Records → 200 games, choose games200.json, check the preview and import.
The output holds member names, so never commit it (this repo is public).

Each list is a table: CLUB, GG #, NAME, then one column per tournament ("1990 JEROME", "WEISER 1972-1979").
A cell is 0 or blank (no 200 game that year — NOT "didn't bowl"), or one or more games ("237-202-205").
One output row per game. Rows the script can't read cleanly keep the cell as written, with a reason:
  year_unknown   the "1972-1979" column: a real game, but which year isn't known
  unclear_entry  the cell isn't a plain score (a typo like 201202, a year typed in, "DUP PIN", ...)
"""
import json
import re
import sys
import zipfile
from pathlib import Path

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def docx_rows(path):
    """Rows of the innermost tables (the lists sit inside a one-row outer table)."""
    import xml.etree.ElementTree as ET
    root = ET.fromstring(zipfile.ZipFile(path).read('word/document.xml'))
    rows = []
    for tbl in root.iter(W + 'tbl'):
        if any(True for _ in tbl.iter(W + 'tbl') if _ is not tbl):
            continue
        for tr in tbl.findall(W + 'tr'):
            cells = []
            for tc in tr.findall(W + 'tc'):
                paras = [''.join(t.text or '' for t in p.iter(W + 't')).strip() for p in tc.iter(W + 'p')]
                cells.append(' '.join(x for x in paras if x).strip())
            rows.append(cells)
    return [('', rows)]


def xlsx_rows(path):
    import openpyxl
    out = []
    for ws in openpyxl.load_workbook(path, data_only=True).worksheets:
        rows = []
        for r in ws.iter_rows(values_only=True):
            rows.append(['' if c is None else (str(int(c)) if isinstance(c, float) and c == int(c) else str(c).strip()) for c in r])
        out.append((ws.title, rows))
    return out


def column(head):
    """'1990 JEROME' → (1990, '', 'Jerome'); 'WEISER 1972-1979' → (None, '1972-1979', 'Weiser')."""
    h = re.sub(r'\s+', ' ', head or '').strip()
    rng = re.search(r'(\d{4})\s*-\s*(\d{4})', h)
    if rng:
        return None, f'{rng.group(1)}-{rng.group(2)}', h.replace(rng.group(0), '').strip().title()
    m = re.search(r'\b(19[5-9]\d|20\d\d)\b', h)
    if not m:
        return None, None, None
    site = h.replace(m.group(0), '').strip(' ()').title()
    return int(m.group(1)), '', site


def games(cell):
    """Split a cell into (scores, leftover, note, split_from).

    Leftover text means a person needs to look. Words next to real scores ("212-201 gave her bar") become the note.
    Digits run together ("209223221209", dashes lost in Excel) are split into 3-digit games when every piece is 200–300.
    """
    text = re.sub(r'\s+', ' ', cell).strip()
    notes = []
    m = re.search(r'\(([^)]*)\)', text)
    if m:  # e.g. "210 (Pin/Bar)"
        notes.append(m.group(1).strip())
        text = (text[:m.start()] + text[m.end():]).strip()
    scores, odd, words, split_from = [], [], [], []
    for tok in re.split(r'[\s,/&-]+', text):
        tok = tok.strip('.')
        if not tok or tok == '0':
            continue
        if re.fullmatch(r'\d{3}', tok) and 200 <= int(tok) <= 300:
            scores.append(int(tok))
        elif re.fullmatch(r'\d{6,}', tok) and len(tok) % 3 == 0 and all(200 <= int(tok[i:i + 3]) <= 300 for i in range(0, len(tok), 3)):
            scores += [int(tok[i:i + 3]) for i in range(0, len(tok), 3)]
            split_from.append(tok)
        elif re.fullmatch(r'[A-Za-z]{3,}', tok) and tok.upper() not in ('DUP', 'PIN'):
            words.append(tok)
        else:
            odd.append(tok)
    if words:
        if scores:
            notes.append(' '.join(words))
        else:
            odd += words
    return scores, ' '.join(odd), '; '.join(notes), split_from


def main(args):
    if len(args) < 2:
        sys.exit(__doc__)
    *inputs, out_path = args
    out, files = [], []
    for path in inputs:
        p = Path(path)
        try:
            sheets = xlsx_rows(p) if p.suffix.lower() in ('.xlsx', '.xlsm') else docx_rows(p)
        except (zipfile.BadZipFile, KeyError):
            print(f'skipped {p.name}: not a readable Word/Excel file', file=sys.stderr)
            continue
        for sheet, rows in sheets:
            label = f'{p.stem}{" · " + sheet if sheet else ""}'
            hi = next((i for i, r in enumerate(rows) if len(r) > 3 and r[2].strip().upper() == 'NAME'), None)
            if hi is None:
                print(f'skipped {label}: no year columns found', file=sys.stderr)
                continue
            cols = [column(c) for c in rows[hi]]
            n_before = len(out)
            for ri, r in enumerate(rows[hi + 1:], start=hi + 2):
                if len(r) < 4 or not r[2].strip() or r[2].strip().upper() == 'NAME':
                    continue  # letter dividers (A, B, …), blank rows, repeated header rows
                club, gg, name = r[0].strip(), r[1].strip(), re.sub(r'\s+', ' ', r[2]).strip()
                gg = int(gg) if re.fullmatch(r'\d+', gg) else None
                for ci in range(3, min(len(r), len(cols))):
                    year, rng, site = cols[ci]
                    cell = (r[ci] or '').strip()
                    if rng is None or cell in ('', '0'):
                        continue
                    scores, odd, note, split_from = games(cell)
                    if split_from:
                        note = '; '.join(x for x in [note, f'written as {", ".join(split_from)}'] if x)
                    base = {'list': label, 'gg': gg, 'name': name, 'club': club, 'year': year, 'year_range': rng,
                            'site': site, 'raw': cell, 'note': note}
                    for gi, s in enumerate(scores):
                        out.append({**base, 'key': f'{label}|r{ri}|c{ci}|g{gi}', 'score': s,
                                    'reason': 'year_unknown' if year is None else ''})
                    if odd:
                        out.append({**base, 'key': f'{label}|r{ri}|c{ci}|odd', 'score': None, 'reason': 'unclear_entry'})
            files.append({'list': label, 'rows': len(out) - n_before})
    Path(out_path).write_text(json.dumps({'kind': 'games200', 'version': 1, 'lists': files, 'rows': out}, indent=0))
    n = len(out)
    print(f'{n} rows written to {out_path}')
    for f in files:
        print(f"  {f['list']}: {f['rows']}")
    print(f"  year unknown: {sum(1 for x in out if x['reason'] == 'year_unknown')}, "
          f"unclear: {sum(1 for x in out if x['reason'] == 'unclear_entry')}, "
          f"no GG#: {sum(1 for x in out if x['gg'] is None)}")


if __name__ == '__main__':
    main(sys.argv[1:])
