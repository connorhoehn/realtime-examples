// src/core/moved-client.ts
//
// Teardown for a client whose session resumed on another node while this node
// still held the old socket. The ordinary disconnect handlers announce that
// the person left (offline frame, left the call, left the room) and delete
// shared records; here only this node's own bookkeeping may go.

type Handler = (clientId: string) => unknown;

/** Handlers of library services whose own disconnect handler ends shared state. */
const LOCAL_ONLY: Record<string, (service: any, clientId: string) => void> = {
    // The same maps CallService drops when its router is not ready.
    call: (service, clientId) => {
        service.dropLobbyWatcher?.(clientId);
        service.participantUserIds?.delete(clientId);
        service.clientToCalls?.delete(clientId);
        for (const [lobby, present] of service.roomLobbyPresence ?? []) {
            if (present.delete(clientId) && present.size === 0) service.roomLobbyPresence.delete(lobby);
        }
    },
    room: (service, clientId) => {
        for (const slug of service.clientToSubscriptions?.get(clientId) ?? []) {
            const subscribers = service.roomSubscribers?.get(slug);
            if (subscribers?.delete(clientId) && subscribers.size === 0) service.roomSubscribers.delete(slug);
        }
        service.clientToSubscriptions?.delete(clientId);
        service.indexSubscribers?.delete(clientId);
    },
    cursor: (service, clientId) => {
        const channel = service.clientCursors?.get(clientId)?.channel;
        service.clientCursors?.delete(clientId);
        const cursors = service.channelCursors?.get(channel);
        if (cursors?.delete(clientId) && cursors.size === 0) service.channelCursors.delete(channel);
        service.cursorUpdateThrottle?.delete(clientId);
    },
    // An upload in progress is not failed by the socket moving.
    fileupload: () => undefined,
};

/** What to run for `service` when its client moved to another node. */
export function movedAwayHandler(serviceName: string, service: any): Handler | undefined {
    if (typeof service.onClientMovedAway === 'function') return service.onClientMovedAway;
    const local = LOCAL_ONLY[serviceName];
    if (local) return (clientId) => local(service, clientId);
    return service.handleDisconnect || service.onClientDisconnect;
}
