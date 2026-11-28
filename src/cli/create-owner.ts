import "dotenv/config";
import { readFile } from "node:fs/promises";
import { loadConfig } from "../config/env.js";
import { createDatabase } from "../db/client.js";
import { createOwner, ownerExists } from "../services/admin-auth.js";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../security/passwords.js";

/**
 * Create the single owner account from the local machine.
 *
 *   npm run admin:create-owner -- --email owner@example.com
 *   npm run admin:create-owner -- --email owner@example.com --password-file C:\secure\owner-password.txt
 *
 * Rules:
 * - The password is never accepted as a command-line argument (arguments leak into shell history and
 *   process lists). It is read from a hidden prompt, or from a file you name.
 * - If a password file is used, delete it after the account is created.
 * - Refuses to run if an owner account already exists.
 * - Uses the application database role, which has the INSERT rights this needs and nothing more.
 */

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

/** Read a line from the terminal without echoing it. */
function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error("No interactive terminal. Use --password-file for non-interactive runs."));
      return;
    }
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    let input = "";
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\n");
          resolve(input);
          return;
        }
        if (char === "\u0003") {
          // Ctrl+C
          stdin.setRawMode(false);
          process.stdout.write("\n");
          reject(new Error("cancelled"));
          return;
        }
        if (char === "\u007f" || char === "\b") {
          input = input.slice(0, -1);
          continue;
        }
        input += char;
      }
    };
    stdin.on("data", onData);
  });
}

async function main(): Promise<void> {
  const email = argValue("--email");
  if (!email) {
    throw new Error("Usage: npm run admin:create-owner -- --email <address> [--password-file <path>]");
  }

  const config = loadConfig();
  const database = createDatabase(config.DATABASE_URL);
  try {
    if (await ownerExists(database.orm)) {
      throw new Error("An owner account already exists. This phase supports exactly one owner.");
    }

    const passwordFile = argValue("--password-file");
    let password: string;
    if (passwordFile) {
      password = (await readFile(passwordFile, "utf8")).replace(/\r?\n$/, "");
    } else {
      password = await readHidden("Owner password (hidden): ");
      const confirm = await readHidden("Repeat password (hidden): ");
      if (password !== confirm) throw new Error("The two passwords do not match.");
    }

    if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
      throw new Error(`Password must be ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} characters.`);
    }

    const created = await createOwner(database.orm, email, password, "cli");
    console.log(`Owner account created for ${created.email}.`);
    console.log("Sign in through the admin API. The password was not printed or stored outside the hash.");
  } finally {
    await database.close();
  }
}

main().catch((error: unknown) => {
  // Messages here are written by this file or by the service layer. None include password values.
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`Failed: ${message}`);
  process.exitCode = 1;
});
