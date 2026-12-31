// Run by the commit-msg hook: `node scripts/commit-msg-check.ts <message file>`. Exit 0 when the message follows the rule, 1 (with a plain
// refusal on stderr) when it does not. The rule is src/git/commit-message.ts, with the commit contract of the repository's project
// (src/git/hook-contract.ts: the installation's profile files, else the defaults; a missing or broken profile never blocks a commit).
import { readFileSync } from 'node:fs';
import { checkCommitMessage, refusalText } from '../src/git/commit-message.ts';
import { hookContract } from '../src/git/hook-contract.ts';

const file = process.argv[2];
if (!file) {
  process.stderr.write('usage: node scripts/commit-msg-check.ts <commit message file>\n');
  process.exit(64);
}
const contract = hookContract(process.cwd());
const result = checkCommitMessage(readFileSync(file, 'utf8'), contract);
if (!result.ok) {
  process.stderr.write(`${refusalText(result, contract)}\n`);
  process.exit(1);
}
