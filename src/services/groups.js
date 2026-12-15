'use strict';

const { AppError } = require('./errors');
const groups = require('../data/groups');
const topics = require('../data/topics');
const { withTransaction } = require('../data/db');
const { cleanTopics } = require('./topic-names');

function requireActor(actor) {
  if (!actor) throw new AppError('unauthenticated', 'Sign in to continue');
}

function invalid(message, field = null) {
  return new AppError('invalid', message, { field });
}

function parseGroupInput(input) {
  const title = String(input.title ?? '').trim();
  if (title.length < 3 || title.length > 100) throw invalid('Title must be 3 to 100 characters', 'title');
  const description = String(input.description ?? '').trim();
  if (description.length > 1000) throw invalid('Description must be 1000 characters or fewer', 'description');
  const capacity = Number(input.capacity);
  if (!Number.isInteger(capacity) || capacity < 2 || capacity > 50) {
    throw invalid('Places must be a whole number from 2 to 50', 'capacity');
  }
  return { title, description, capacity, topicNames: cleanTopics(input.topics) };
}

async function tagGroup(client, groupId, names) {
  for (const name of names) {
    await groups.linkTopic(client, { groupId, topicId: await topics.upsert(client, name) });
  }
}

// An id that cannot be a group id is the same as a group that does not exist.
function checkId(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw new AppError('not_found', 'Group not found');
  return id;
}

function createGroupsService({ pool }) {
  // Reads the group inside a transaction with its row locked, or throws not_found.
  async function lockGroup(client, id) {
    const group = await groups.lockById(client, checkId(id));
    if (!group) throw new AppError('not_found', 'Group not found');
    return group;
  }

  // Only the owner may change or delete a group. This rule lives here, not in a route handler,
  // so the web pages, the JSON API and the MCP server all get it.
  async function lockOwnedGroup(client, actor, id) {
    const group = await lockGroup(client, id);
    if (group.ownerId !== actor.id) throw new AppError('forbidden', 'Only the owner can change this group');
    return group;
  }

  // Groups with a free place, newest first. Needs a signed-in user.
  async function listOpenGroups(actor, { topic }) {
    requireActor(actor);
    const name = typeof topic === 'string' && topic.trim() ? topic.trim() : null;
    return groups.listOpen(pool, { topic: name });
  }

  // One group with its members, and what the asking user is in it: 'owner', 'member' or null.
  async function getGroup(actor, id) {
    requireActor(actor);
    const group = await groups.findById(pool, checkId(id));
    if (!group) throw new AppError('not_found', 'Group not found');
    const members = await groups.listMembers(pool, group.id);
    const mine = members.find((member) => member.userId === actor.id);
    return { ...group, members, viewerRole: mine ? mine.role : null };
  }

  // Creates the group, makes the creator its owner and member, and tags it, all or nothing.
  async function createGroup(actor, input) {
    requireActor(actor);
    const { title, description, capacity, topicNames } = parseGroupInput(input);
    const id = await withTransaction(pool, async (client) => {
      const groupId = await groups.insert(client, { ownerId: actor.id, title, description, capacity });
      await groups.addMember(client, { groupId, userId: actor.id, role: 'owner' });
      await tagGroup(client, groupId, topicNames);
      return groupId;
    });
    return groups.findById(pool, id);
  }

  // The group row is locked while we count, so two people taking the last place cannot both win.
  async function joinGroup(actor, id) {
    requireActor(actor);
    await withTransaction(pool, async (client) => {
      const group = await lockGroup(client, id);
      if (await groups.findMembership(client, { groupId: group.id, userId: actor.id })) {
        throw new AppError('conflict', 'You are already in this group');
      }
      if ((await groups.countMembers(client, group.id)) >= group.capacity) {
        throw new AppError('conflict', 'This group is full');
      }
      await groups.addMember(client, { groupId: group.id, userId: actor.id, role: 'member' });
    });
    return groups.findById(pool, id);
  }

  async function leaveGroup(actor, id) {
    requireActor(actor);
    await withTransaction(pool, async (client) => {
      const group = await lockGroup(client, id);
      const membership = await groups.findMembership(client, { groupId: group.id, userId: actor.id });
      if (!membership) throw new AppError('conflict', 'You are not in this group');
      if (membership.role === 'owner') throw new AppError('conflict', 'Owners must delete the group instead');
      await groups.removeMember(client, { groupId: group.id, userId: actor.id });
    });
  }

  async function updateGroup(actor, id, input) {
    requireActor(actor);
    const { title, description, capacity, topicNames } = parseGroupInput(input);
    await withTransaction(pool, async (client) => {
      const group = await lockOwnedGroup(client, actor, id);
      if ((await groups.countMembers(client, group.id)) > capacity) {
        throw invalid('Places cannot be fewer than the current members', 'capacity');
      }
      await groups.update(client, { id: group.id, title, description, capacity });
      await groups.clearTopics(client, group.id);
      await tagGroup(client, group.id, topicNames);
    });
    return groups.findById(pool, id);
  }

  // Removing the group removes its memberships and topic links in the same transaction.
  async function deleteGroup(actor, id) {
    requireActor(actor);
    await withTransaction(pool, async (client) => {
      const group = await lockOwnedGroup(client, actor, id);
      await groups.remove(client, group.id);
    });
  }

  return { listOpenGroups, getGroup, createGroup, joinGroup, leaveGroup, updateGroup, deleteGroup };
}

module.exports = { createGroupsService };
