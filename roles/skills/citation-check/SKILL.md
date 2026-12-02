---
name: citation-check
description: Check that every reference exists and says what the text claims.
---

# Citation check

1. List each citation with the sentence it supports.
2. Find it, do not write it from memory:
   - title to DOI: `curl -s "https://api.crossref.org/works?query.title=WORDS+OF+TITLE&rows=3&select=DOI,title,author,volume,issued"`
   - DOI check: `curl -s -o /dev/null -w "%{http_code}" https://doi.org/api/handles/THE_DOI` must print 200; 404 means the DOI is wrong.
   - No network: write `[citation needed]` and stop there.
3. For each: open the DOI, arXiv or publisher page. Compare title, authors, year, venue. Not found: mark `[citation needed]`; never repair it from memory.
4. Open the paper and find the passage or table that supports the sentence. Note the section.
5. Verdict: supports, supports partly (say what), does not support, not opened.
6. Prefer the published version over the preprint; fetch BibTeX from the publisher, ACL Anthology, DBLP or Crossref.
7. Fix capitals in titles with braces; one key per paper; drop unused entries.
8. Numbers quoted from a paper: check metric, data and split too.

Good: "Table 2 of the paper: WER 5.1 on test-clean; our text says 5.1 on LibriSpeech: partly, name the split."
Adapted ideas: Orchestra Research ml-paper-writing (MIT).
