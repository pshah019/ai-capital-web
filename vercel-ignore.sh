#!/bin/bash
# Exit 0 = skip the Vercel build (only data files changed). Exit 1 = build.
git diff --quiet HEAD^ HEAD -- . \
  ':(exclude)hype.json' ':(exclude)hype-history.json' \
  ':(exclude)f13.json' ':(exclude)f13-notes.json' \
  ':(exclude)ret.json' ':(exclude)ret-history.json' ':(exclude)ret-holdings.json' ':(exclude)ret-notes.json' \
  ':(exclude)warn.json' ':(exclude)riskdiff.json' ':(exclude)riskcache.json'
