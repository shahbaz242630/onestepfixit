#!/usr/bin/env node
// Add a new Google review to src/data/google-reviews.json (newest first).
//
//   node scripts/add-review.mjs --id <google review id> --name "Customer Name" --rating 5 --text "Exact words"
//   (--text "" for a stars-only review)
//
// The review id is the `data-review-id` of the review on the Google Maps listing; the site
// builds the "Read on Google" link from it. Copy the customer's words EXACTLY — never edit,
// shorten or leave out a review (owner rule 2026-12-20: all reviews, good or bad).
// Average and count on the site are calculated from the list; tests/google-reviews.test.mjs checks the file.
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = new URL('../src/data/google-reviews.json', import.meta.url);

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const review = { id: arg('id'), name: arg('name'), rating: Number(arg('rating')), text: arg('text') ?? '' };
const problems = [];
if (!review.id || !/^[A-Za-z0-9_-]+={0,2}$/.test(review.id)) problems.push('--id is missing or not a Google review id');
if (!review.name?.trim()) problems.push('--name is missing');
if (!Number.isInteger(review.rating) || review.rating < 1 || review.rating > 5) problems.push('--rating must be 1 to 5');
if (problems.length) {
  console.error(`Not added:\n - ${problems.join('\n - ')}`);
  process.exit(1);
}

const data = JSON.parse(readFileSync(FILE, 'utf8'));
if (data.reviews.some((r) => r.id === review.id)) {
  console.error(`Not added: review ${review.id} is already in the list.`);
  process.exit(1);
}
data.reviews.unshift({ id: review.id, name: review.name.trim(), rating: review.rating, text: review.text });
data.asOf = new Date().toISOString().slice(0, 10);
writeFileSync(FILE, `${JSON.stringify(data, null, 2)}\n`);

const avg = data.reviews.reduce((n, r) => n + r.rating, 0) / data.reviews.length;
console.log(`Added ${review.name} (${review.rating}★). Now ${data.reviews.length} reviews, average ${avg.toFixed(1)}.`);
