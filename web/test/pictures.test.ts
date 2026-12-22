import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_UPLOAD_BYTES, explorerPicture, maySavePicture, pictureName, pictureType, readUpTo } from "../src/lib/chimi/picture-rules.ts";

const bytes = (...b: number[]) => new Uint8Array([...b, ...new Array(16).fill(0)]);
const text = (s: string) => new TextEncoder().encode(s);

test("a file is what its first bytes say", () => {
  assert.equal(pictureType(bytes(0xff, 0xd8, 0xff, 0xe0)), "image/jpeg");
  assert.equal(pictureType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), "image/png");
  assert.equal(pictureType(text("GIF89a......")), "image/gif");
  assert.equal(pictureType(text("GIF87a......")), "image/gif");
  assert.equal(pictureType(text("RIFF\u0001\u0002\u0003\u0004WEBPVP8 ")), "image/webp");
});

test("anything else isn't a picture, whatever it's called", () => {
  for (const other of [text("<svg xmlns='http://www.w3.org/2000/svg'>"), text("<!doctype html>"), text("RIFF\u0001\u0002\u0003\u0004WAVEfmt "), text("GIF"), bytes(0x89, 0x50, 0x4e, 0x47), new Uint8Array()]) {
    assert.equal(pictureType(other), undefined);
  }
});

test("a file is stored under a plain name that ends in what it is", () => {
  assert.equal(pictureName("cat.jpg", "image/jpeg"), "cat.jpg");
  assert.equal(pictureName("page.html", "image/png"), "page.png");
  assert.equal(pictureName("../../x/강아지 1.gif", "image/webp"), "1.webp");
  assert.equal(pictureName("", "image/gif"), "image.gif");
  assert.ok(pictureName("a".repeat(500), "image/png").length <= 80);
});

test("a coin's picture must be in Chimi's store, or be the one it already has", () => {
  const url = "https://pics.example/a.jpg";
  assert.equal(maySavePicture(url, { hasStore: true, own: true }), true);
  assert.equal(maySavePicture(url, { hasStore: true, own: false }), false);
  assert.equal(maySavePicture(url, { hasStore: true, own: false, stored: url }), true);
  assert.equal(maySavePicture(`${url}?2`, { hasStore: true, own: false, stored: url }), false);
  assert.equal(maySavePicture("", { hasStore: true, own: false }), true, "no picture at all");
  assert.equal(maySavePicture(url, { hasStore: false, own: false }), true, "local work, without a store");
});

test("the explorer's picture is shown only from the explorer's own host", () => {
  const home = "https://sepolia-explorer.giwa.io";
  assert.equal(explorerPicture(`${home}/assets/a.png`, home), `${home}/assets/a.png`);
  for (const icon of ["https://pics.example/a.png", "http://sepolia-explorer.giwa.io/a.png", "https://sepolia-explorer.giwa.io.evil.example/a.png", "https://user:pw@sepolia-explorer.giwa.io/a.png", "ipfs://Qm", null, undefined, ""]) {
    assert.equal(explorerPicture(icon, home), undefined, String(icon));
  }
  assert.equal(explorerPicture("https://pics.example/a.png", ""), undefined, "a chain without an explorer");
});

test("a body is read whole up to the limit", async () => {
  assert.deepEqual(await readUpTo(new Response("hello").body, 5), text("hello"));
  assert.equal(await readUpTo(null, 5), undefined);
});

test("reading stops as soon as the limit is passed", async () => {
  let sent = 0;
  let stopped = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(c) {
      sent += 1000;
      c.enqueue(new Uint8Array(1000));
    },
    cancel() {
      stopped = true;
    },
  });
  assert.equal(await readUpTo(endless, 10_000), undefined);
  assert.ok(stopped);
  assert.ok(sent < 15_000, `read ${sent} bytes`);
});

test("an upload is at most 100 KB", () => {
  assert.equal(MAX_UPLOAD_BYTES, 102_400);
});
