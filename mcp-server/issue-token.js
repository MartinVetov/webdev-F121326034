'use strict';

// Signs in as a person and prints a session token to use as MCP_TOKEN. The token is a normal
// session, so it lets the MCP server do exactly what that person may do, and it expires after
// seven days. The password is read from the terminal (not shown) or, when piped, from stdin;
// it is never taken from the command line, where it would end up in shell history.
//
//   npm run mcp:token -- you@example.com
const readline = require('node:readline');
const { createPool } = require('../src/data/db');
const { createContainer } = require('../src/container');

function readPassword(prompt) {
    process.stderr.write(prompt);

    if (!process.stdin.isTTY) {
        return (async () => {
            const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

            // The first line is the password; an input that ends without a line means no password.
            for await (const line of input) {
                input.close();

                return line;
            }

            return '';
        })();
    }

    return new Promise(resolve => {
        let value = '';

        process.stdin.setRawMode(true);
        process.stdin.resume();
        process.stdin.setEncoding('utf8');

        const onData = chunk => {
            for (const char of chunk) {
                if (char === '\r' || char === '\n' || char === '\u0004') {
                    process.stdin.setRawMode(false);
                    process.stdin.pause();
                    process.stdin.off('data', onData);
                    process.stderr.write('\n');

                    return resolve(value);
                }

                if (char === '\u0003') {
                    process.exit(130);
                }

                value = char === '\u007f' ? value.slice(0, -1) : value + char;
            }
        };

        process.stdin.on('data', onData);
    });
}

async function main() {
    const email = process.argv[2];

    if (!email) {
        throw new Error('Usage: npm run mcp:token -- you@example.com');
    }

    const pool = createPool(process.env.DATABASE_URL);

    try {
        const { services } = createContainer(pool);
        const { token } = await services.auth.signIn({ email, password: await readPassword(`Password for ${email}: `) });

        console.log(token);
        console.error('Put this in .env as MCP_TOKEN. It works for seven days.');
    } finally {
        await pool.end();
    }
}

main().catch(err => {
    console.error(err.message);
    process.exitCode = 1;
});
