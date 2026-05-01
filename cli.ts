#!/usr/bin/env bun
import { resolve } from "path";
import { mkdirSync, writeFileSync } from "fs";

const args = process.argv.slice(2);

if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
  console.log(`blossom-compliance — Blossom server compliance test suite

Usage:
  blossom-compliance <server-url> [server-url ...]
  BLOSSOM_SERVER_URL=<url> blossom-compliance

Tests a live Blossom server against the BUD specifications.
Writes HTML + JSON report to ./report/`);

  process.exit(0);
}

// Set env so report.ts picks it up
const urls = args.filter((a) => !a.startsWith("-"));
if (urls.length > 0) {
  process.env.BLOSSOM_SERVER_URL = urls.join(",");
}

// Run the same report logic
import("./report.ts");
