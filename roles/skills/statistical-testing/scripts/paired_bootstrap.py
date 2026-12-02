"""Paired bootstrap of the mean difference between two systems. Standard library only.
Usage: python3 paired_bootstrap.py scores.csv    (header: unit,a,b; several rows per unit are averaged first)"""
import csv
import random
import sys
from collections import defaultdict
from statistics import mean

groups = defaultdict(list)
with open(sys.argv[1], newline="") as handle:
    for row in csv.DictReader(handle):
        groups[row["unit"]].append((float(row["a"]), float(row["b"])))
diffs = [mean(b for _, b in rows) - mean(a for a, _ in rows) for rows in groups.values()]
if len(diffs) < 2:
    sys.exit("need at least two independent units")
rng = random.Random(0)
boot = sorted(mean(rng.choices(diffs, k=len(diffs))) for _ in range(10000))
low, high = boot[249], boot[9749]
better = sum(d > 0 for d in diffs)
print(f"units {len(diffs)}  mean b-a {mean(diffs):.4f}  95% interval [{low:.4f}, {high:.4f}]  b higher in {better}")
if len(diffs) < 10:
    print("warning: under 10 units, the interval is too narrow; show the single values too")
