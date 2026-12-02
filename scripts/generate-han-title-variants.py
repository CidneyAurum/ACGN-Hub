"""Generate the title-matching data from the official Unicode 17.0.0 Unihan ZIP."""

import argparse
from collections import defaultdict
import json
from pathlib import Path
from zipfile import ZipFile


def read_script_pairs(archive):
    with ZipFile(archive) as source:
        text = source.read("Unihan_Variants.txt").decode("utf-8")
    if "# Unicode Version 17.0.0" not in text.splitlines():
        raise ValueError("Expected Unicode 17.0.0 Unihan_Variants.txt")

    simplified = defaultdict(set)
    traditional = defaultdict(set)
    explicit_simplified_pairs = set()
    explicit_traditional_pairs = set()
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        codepoint, property_name, values = line.split("\t")
        if property_name not in {"kSimplifiedVariant", "kTraditionalVariant"}:
            continue
        character = chr(int(codepoint.removeprefix("U+"), 16))
        for raw in values.split():
            other = chr(int(raw.removeprefix("U+"), 16))
            if property_name == "kSimplifiedVariant":
                simplified[character].add(other)
                traditional[other].add(character)
                explicit_simplified_pairs.add((character, other))
            else:
                simplified[other].add(character)
                traditional[character].add(other)
                explicit_traditional_pairs.add((other, character))
    reciprocal = explicit_simplified_pairs & explicit_traditional_pairs
    return simplified, traditional, reciprocal


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("unihan_zip", type=Path)
    args = parser.parse_args()
    simplified, traditional, reciprocal = read_script_pairs(args.unihan_zip)
    # A reused character or a many-to-one mapping is suitable only for search.
    unambiguous = {}
    for source, targets in simplified.items():
        if len(targets) == 1 and source not in traditional:
            target = next(iter(targets))
            if (source, target) in reciprocal and target not in simplified and traditional[target] == {source}:
                unambiguous[source] = target
    matches = {
        source: "".join(sorted(targets - {source}))
        for source, targets in simplified.items()
        if targets - {source}
    }
    output = Path(__file__).resolve().parents[1] / "src/domain/han-title-variants-data.json"
    data = {"unicodeVersion": "17.0.0", "matches": matches, "unambiguous": "".join(sorted(unambiguous))}
    serialized = json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
    if not output.is_file() or output.read_text("utf-8") != serialized:
        output.write_text(serialized, "utf-8", newline="\n")


if __name__ == "__main__":
    main()
