/**
 * Who sees and gives which tasks (Tasks redesign stage 4). One set of rules for Tasks and the
 * Chief of Staff, enforced on the server:
 *
 *   Founders and admins  see and give everything.
 *   Managers             see their own tasks, their team's and the ones they gave; give tasks to
 *                        themselves and their team (the people whose manager they are, set on the
 *                        Admin page; one level down), and to AI employees.
 *   Employees            see their own tasks and the ones they gave; give tasks only to themselves.
 *
 * Tasks someone gave before these rules stay visible to them ("the ones they gave").
 */
const authStore = require('../auth/store');
const { canGiveAiWork, AI_WORK_REFUSED } = require('../auth/roles');

const LEADERS = ['admin', 'founder'];
const ASSIGN_REFUSED = {
  employee: 'You can give tasks only to yourself. Ask your manager to give work to someone else.',
  manager: 'You can give tasks only to yourself and the people in your team.',
};

/** What this person may reach: everything, or a team (Set of user ids). */
async function accessFor(dataDir, user) {
  if (!user) return { all: false, manager: false, team: new Set() };
  if (LEADERS.includes(user.role)) return { all: true, manager: true, team: new Set() };
  if (user.role === 'manager') {
    const users = await authStore.listUsers(dataDir);
    return { all: false, manager: true, team: new Set(users.filter((u) => u.managerId === user.id).map((u) => u.id)) };
  }
  return { all: false, manager: false, team: new Set() };
}

const isOwner = (task, user) => !!task && !!user && task.assigned_to_type === 'human' && task.assigned_to_id === user.id;
/** The human who gave the task (assigned it, or started its AI run). */
const isRequester = (task, user) => !!user && !!task
  && ((task.assigned_by_type !== 'ai' && task.assigned_by_id === user.id) || task.initiating_user_id === user.id);
const inTeam = (task, access) => task.assigned_to_type === 'human' && access.team.has(task.assigned_to_id);

function canSee(task, user, access) {
  return access.all || isOwner(task, user) || isRequester(task, user) || inTeam(task, access);
}

/** May re-plan the task (title, dates, priority, assignee), not only move it forward. */
function canManage(task, user, access) {
  return access.all || (access.manager && (isOwner(task, user) || isRequester(task, user) || inTeam(task, access)));
}

/** Null when allowed, else the reason. `target` is { type, id }. */
function assignRefusal(target, user, access) {
  if (!target) return null;
  if (target.type === 'ai') return canGiveAiWork(user) ? null : AI_WORK_REFUSED;
  if (access.all || target.id === user.id) return null;
  if (access.manager && access.team.has(target.id)) return null;
  return access.manager ? ASSIGN_REFUSED.manager : ASSIGN_REFUSED.employee;
}

/** The people a Chief of Staff plan or follow-up may reach, for a delegating user. */
async function delegationTeam(dataDir, user) {
  const access = await accessFor(dataDir, user);
  return access.all ? null : new Set([user.id, ...access.team]);
}

module.exports = { accessFor, canSee, canManage, assignRefusal, isOwner, isRequester, delegationTeam, ASSIGN_REFUSED };
