
const fs = require('node:fs');
const path = require('node:path');
const { createPool } = require('../src/data/db');
const { createContainer } = require('../src/container');
const { AppError } = require('../src/services/errors');

const lectures = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'lectures.json'), 'utf8')
);

const tools = [
    {
        name: 'find_lecture',
        description: 'Find a course lecture by number and return its title and topics.',
        inputSchema: {
            type: 'object',
            properties: {
                number: {
                    type: 'integer',
                    description: 'Lecture number from 1 to 10'
                }
            },
            required: ['number']
        }
    },
    {
        name: 'count_lectures',
        description: 'Count the total number of course lectures.',
        inputSchema: {
            type: 'object',
            properties: {}
        }
    },
    {
        name: 'list_open_groups',
        description: 'List study groups that still have a free place, optionally only those tagged with one topic name. Returns the id, title, topics, owner and free places of each group.',
        inputSchema: {
            type: 'object',
            properties: {
                topic: {
                    type: 'string',
                    description: 'Only groups tagged with this topic, for example "Algebra". Leave out to list all open groups.'
                }
            }
        }
    },
    {
        name: 'get_group',
        description: 'Get one study group by its numeric id, with its topics, owner, free places and members, and whether the signed-in user is its owner, a member, or not in it.',
        inputSchema: {
            type: 'object',
            properties: {
                id: {
                    type: 'integer',
                    description: 'The id of the study group, as returned by list_open_groups'
                }
            },
            required: ['id']
        }
    },
    {
        name: 'join_group',
        description: 'Join the signed-in user to a study group by its numeric id. Refused with a readable message if the group is full or the user is already in it. It can only join the signed-in user, never anyone else.',
        inputSchema: {
            type: 'object',
            properties: {
                id: {
                    type: 'integer',
                    description: 'The id of the study group to join'
                }
            },
            required: ['id']
        }
    },
    {
        name: 'upcoming_sessions',
        description: 'List the next study sessions (up to 10, soonest first) in every group the signed-in user owns or has joined, with the group, the time in Sofia, the length, the place and the note.',
        inputSchema: {
            type: 'object',
            properties: {}
        }
    }
];

function toolResult(text, isError = false) {
    return {
        content: [{ type: 'text', text: String(text) }],
        isError
    };
}

// ---- the project tools -----------------------------------------------------
// Each one calls the same service function as the matching HTTP route, as the user who owns
// MCP_TOKEN, so it gets exactly the same rules (full groups, ownership, signed-in only).
// Nothing in this file talks to the database.

let runtime = null; // { services, token, pool? }, built on the first project tool call

function useRuntime(value) {
    runtime = value;
}

function getRuntime() {
    if (!runtime) {
        if (!process.env.DATABASE_URL) {
            throw new AppError('invalid', 'The MCP server is not configured: DATABASE_URL is missing');
        }
        const pool = createPool(process.env.DATABASE_URL);
        runtime = { services: createContainer(pool).services, token: process.env.MCP_TOKEN, pool };
    }
    return runtime;
}

async function closeRuntime() {
    if (runtime?.pool) await runtime.pool.end();
    runtime = null;
}

function groupId(args) {
    if (!Number.isInteger(args.id)) {
        throw new AppError('invalid', 'Group id must be an integer');
    }
    return args.id;
}

function summary(group) {
    return {
        id: group.id,
        title: group.title,
        description: group.description,
        topics: group.topics,
        owner: group.ownerName,
        capacity: group.capacity,
        freePlaces: group.freePlaces
    };
}

const PROJECT_TOOLS = {
    list_open_groups: async (services, actor, args) =>
        (await services.groups.listOpenGroups(actor, { topic: args.topic })).map(summary),

    get_group: async (services, actor, args) => {
        const group = await services.groups.getGroup(actor, groupId(args));

        return {
            ...summary(group),
            you: group.viewerRole ?? 'not in this group',
            members: group.members.map(member => ({ name: member.displayName, role: member.role }))
        };
    },

    join_group: async (services, actor, args) => ({
        message: 'You joined this group.',
        group: summary(await services.groups.joinGroup(actor, groupId(args)))
    }),

    upcoming_sessions: async (services, actor) =>
        (await services.studySessions.listMine(actor)).map(session => ({
            group: session.groupTitle,
            groupId: session.groupId,
            when: session.when,
            startsAt: session.startsAt.toISOString(),
            minutes: session.durationMinutes,
            place: session.location,
            note: session.note
        }))
};

async function runProjectTool(name, args) {
    try {
        const { services, token } = getRuntime();
        const actor = await services.auth.authenticate(token);

        if (!actor) {
            return toolResult('Not signed in: MCP_TOKEN is missing, invalid or expired. Create one with "npm run mcp:token".', true);
        }

        return toolResult(JSON.stringify(await PROJECT_TOOLS[name](services, actor, args ?? {})));
    } catch (err) {
        if (err instanceof AppError) {
            return toolResult(err.message, true);
        }

        console.error(err); // stderr only: stdout is the protocol

        return toolResult('Something went wrong. Please try again.', true);
    }
}

async function executeTool(name, args = {}) {
    switch (name) {
        case 'list_open_groups':
        case 'get_group':
        case 'join_group':
        case 'upcoming_sessions':
            return runProjectTool(name, args);

        case 'find_lecture': {
            const number = args.number;

            if (!Number.isInteger(number)) {
                return toolResult('Lecture number must be an integer', true);
            }

            const lecture = lectures.find(item => item.number === number);

            return lecture ? toolResult(JSON.stringify(lecture)) :
                             toolResult(`Lecture ${number} not found`, true);
        }

        case 'count_lectures':
            return toolResult(lectures.length);

        default:
            return null;
    }
}

module.exports = { tools, executeTool, useRuntime, closeRuntime };
