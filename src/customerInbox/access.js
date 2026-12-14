/**
 * Who may work in a Customer Executive workspace (one business), shared by
 * the Customer Inbox and the deals pipeline.
 *
 *   manage: founder/admin or the workspace creator
 *   use:    also anyone with a chat from that workspace assigned to them
 */
const conversations = require('../customerExecutive/conversations');
const { getWorkspace } = require('../customerExecutive/store');
const { getChatbotById } = require('../customerExecutive/chatbots');

const isAdmin = (user) => ['founder', 'admin'].includes(user && user.role);

/** { ws, manage } or null when this user has no business there. */
async function workspaceAccess(dataDir, user, workspaceId) {
  const ws = workspaceId ? await getWorkspace(dataDir, String(workspaceId)) : null;
  if (!ws || !user) return null;
  if (isAdmin(user) || ws.creator_id === user.id) return { ws, manage: true };
  const mine = await conversations.listInboxConversations(dataDir, { chatbotIds: [], userId: String(user.id) });
  for (const c of mine) {
    const b = await getChatbotById(dataDir, c.chatbot_id);
    if (b && b.workspace_id === ws.id) return { ws, manage: false };
  }
  return null;
}

module.exports = { isAdmin, workspaceAccess };
