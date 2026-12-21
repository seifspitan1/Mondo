/**
 * Owner-operated local helper to generate a salted scrypt ADMIN_PASSWORD_HASH.
 *
 * Security guarantees:
 * - Never accepts passwords as command-line arguments (avoids shell history / ps leaks).
 * - Disables terminal echo on interactive TTY input.
 * - Also accepts piped stdin (e.g. for isolated synthetic tests) without echoing the input.
 * - Prints ONLY the generated `scrypt$n=32768,r=8,p=3$<saltHex>$<hashHex>` value.
 * - Treat the generated hash as sensitive and do NOT commit it to Git or paste it into reports.
 */

import readline from 'node:readline';
import { hashPasswordScrypt, MAX_PASSWORD_LENGTH } from '../src/services/auth.service.js';

function readHiddenLine(prompt) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true
    });
    const origWrite = rl._writeToOutput;
    let muted = false;
    rl._writeToOutput = function writeMuted(str) {
      if (muted) {
        if (str.includes('\n') || str.includes('\r')) {
          origWrite.call(this, '\n');
        }
        return;
      }
      origWrite.call(this, str);
    };
    rl.on('SIGINT', () => {
      rl.close();
      reject(new Error('Cancelled.'));
    });
    process.stderr.write(prompt);
    muted = true;
    rl.question('', (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function readStdinLine() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    process.stdin.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_PASSWORD_LENGTH * 4) {
        reject(new Error('Input exceeds maximum allowed password length.'));
        process.stdin.destroy();
        return;
      }
      chunks.push(chunk);
    });
    process.stdin.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
      resolve(raw);
    });
    process.stdin.on('error', reject);
  });
}

async function main() {
  if (process.argv.length > 2) {
    process.stderr.write('Error: Do not pass passwords as command-line arguments.\n');
    process.exit(1);
  }
  const password = process.stdin.isTTY
    ? await readHiddenLine('Enter new Admin password (hidden): ')
    : await readStdinLine();

  if (!password || password.length > MAX_PASSWORD_LENGTH) {
    process.stderr.write(`Error: Password must be 1..${MAX_PASSWORD_LENGTH} characters.\n`);
    process.exit(1);
  }
  if (process.stdin.isTTY) {
    const confirm = await readHiddenLine('Confirm password (hidden): ');
    if (confirm !== password) {
      process.stderr.write('Error: Passwords do not match.\n');
      process.exit(1);
    }
  }
  const hash = await hashPasswordScrypt(password);
  process.stdout.write(`${hash}\n`);
}

main().catch((err) => {
  process.stderr.write(`Error: ${err?.message || 'Could not generate hash.'}\n`);
  process.exit(1);
});
