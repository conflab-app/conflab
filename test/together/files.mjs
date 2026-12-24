// The files that are hard to pass between a Mac and Windows. Used by the stand-in, which writes them, and by
// the run, which compares what arrived.
import zlib from 'node:zlib';

const LF = Buffer.from('one\ntwo\nthree\n');
const CRLF = Buffer.from('one\r\ntwo\r\nthree\r\n');
const COMPOSED = '\u00e9';          // é as one character
const DECOMPOSED = 'e\u0301';       // é as an e and an accent

// A PNG of 16 by 16 dots, made here. The bytes 0d 0a in it are what a line ending conversion would break.
function picture() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    const sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(16, 0);
  head.writeUInt32BE(16, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: 16 }, (_, y) => Buffer.from([0, ...Array.from({ length: 16 }, (_, x) => [x * 16, y * 16, 128]).flat()])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// Every computer can have these. folder: one per side, so that both directions are seen.
export const hardFiles = (folder) => [
  { name: `${folder}/lf.txt`, bytes: LF },
  { name: `${folder}/crlf.txt`, bytes: CRLF },
  { name: `${folder}/caf${COMPOSED}.txt`, bytes: Buffer.from(`caf${COMPOSED}\n`) },
  { name: `${folder}/a name with spaces.txt`, bytes: LF },
  { name: `${folder}/${'a-long-folder-name/'.repeat(7)}deep.txt`, bytes: LF },
  { name: `${folder}/run.sh`, bytes: Buffer.from('#!/bin/sh\necho hello\n'), executable: true },
  { name: `${folder}/picture.png`, bytes: picture() },
];

// These not every computer can have. They come from "a third computer": a commit made straight in the shared
// project, one kind at a time, each in a session of its own. stops: what the page must say on both computers, where
// nobody can work on it until the third computer has done `mend` (none of the others may say anything).
// known: true for a fault that is known and does not fail the run.
export const TRAPS = [
  { kind: 'accent', title: 'A name whose accent is a character of its own', files: [
    { name: `accent/caf${DECOMPOSED}.txt`, bytes: LF },
  ] },
  { kind: 'case', title: 'Two names that differ only by case', stops: /"case\/Notes\.txt" and "case\/notes\.txt".*rename one of the two on GitHub/, files: [
    { name: 'case/Notes.txt', bytes: Buffer.from('capital\n') }, { name: 'case/notes.txt', bytes: Buffer.from('small\n') },
  ], mend: [
    { name: 'case/Notes.txt', bytes: null }, { name: 'case/capital.txt', bytes: Buffer.from('capital\n') },
  ] },
  { kind: 'long', title: 'A path longer than Windows allows', files: [
    { name: `long/${'a-long-folder-name/'.repeat(14)}deep.txt`, bytes: LF },
  ] },
];
