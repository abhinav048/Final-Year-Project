"""Render the canonical SeedSure architecture specification to Word."""

from pathlib import Path
import re

from docx import Document

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "docs" / "SYSTEM_ARCHITECTURE_AND_WORKING.md"
OUTPUT = ROOT / "docs" / "SeedSure_Architecture_and_Working_Specification.docx"


def clean(text):
    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r"\1 (\2)", text)
    return text.replace("`", "")


def render():
    document = Document()
    code = False
    table = None
    for line in SOURCE.read_text(encoding="utf-8-sig").splitlines():
        if line.startswith("```"):
            code = not code
            continue
        if code:
            document.add_paragraph(line, style="No Spacing")
            continue
        if not line.startswith("|"):
            table = None
        if line.startswith("|"):
            values = [clean(cell.strip()) for cell in line.strip("|").split("|")]
            if all(re.fullmatch(r":?-+:?", value) for value in values):
                continue
            if table is None:
                table = document.add_table(rows=0, cols=len(values), style="Light Shading Accent 1")
            for cell, value in zip(table.add_row().cells, values):
                cell.text = value
        elif line.startswith("## "):
            document.add_heading(line[3:], level=1)
        elif line.startswith("# "):
            document.add_heading(line[2:], level=0)
        elif line.strip():
            document.add_paragraph(clean(line))
    for grid in document.tables:
        for row in grid.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    paragraph.paragraph_format.keep_together = True
        for cell in grid.rows[0].cells:
            for paragraph in cell.paragraphs:
                paragraph.paragraph_format.keep_with_next = True
    document.core_properties.title = "SeedSure System Architecture and Working Specification"
    document.save(OUTPUT)


if __name__ == "__main__":
    render()
