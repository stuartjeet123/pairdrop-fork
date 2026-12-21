import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import WebSocket from 'ws';
import PairDropServer from './server.js';
import PairDropWsServer from './ws-server.js';

let server;
let base;

before(async () => {
    const conf = {
        port: 0,
        rateLimit: false,
        signalingServer: false,
        buttons: {},
        rtcConfig: {},
        wsFallback: true
    };
    const app = new PairDropServer(conf);
    app.signalingServer = new PairDropWsServer(app.server, conf);
    server = app.server;
    if (!server.listening) await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}/server/http`;
});

after(() => server.close());

async function createSession() {
    const response = await fetch(`${base}/connect?webrtc_supported=true`, { method: 'POST' });
    assert.equal(response.status, 200);
    const session = await response.json();
    assert.equal(session.messages.find(message => message.type === 'ws-config')?.wsConfig.wsFallback, true);
    assert.ok(session.messages.find(message => message.type === 'display-name')?.peerId);
    return session;
}

async function send(session, message) {
    const response = await fetch(base, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${session.token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(message)
    });
    assert.equal(response.status, 204);
}

async function poll(session) {
    const response = await fetch(base, { headers: { Authorization: `Bearer ${session.token}` } });
    assert.equal(response.status, 200);
    return response.json();
}

test('HTTP peers discover and relay signals to WebSocket peers without changing WebSocket behavior', async () => {
    const http = await createSession();
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/server?webrtc_supported=true`);
    const messages = [];
    socket.on('message', message => messages.push(JSON.parse(message)));
    await once(socket, 'open');
    try {
        const wsId = messages.find(message => message.type === 'display-name')?.peerId;
        assert.ok(wsId);
        socket.send(JSON.stringify({ type: 'join-ip-room' }));
        await send(http, { type: 'join-ip-room' });
        const joined = (await poll(http)).find(message => message.type === 'peers');
        assert.ok(joined.peers.some(peer => peer.id === wsId));
        assert.ok(messages.some(message => message.type === 'peer-joined'));

        await send(http, { type: 'signal', roomType: 'ip', to: wsId, sdp: 'test' });
        assert.ok(messages.some(message => message.type === 'signal' && message.sdp === 'test'));

        const httpId = http.messages.find(message => message.type === 'display-name').peerId;
        socket.send(JSON.stringify({ type: 'signal', roomType: 'ip', to: httpId, sdp: 'reply' }));
        assert.ok((await poll(http)).some(message => message.type === 'signal' && message.sdp === 'reply'));

        await send(http, { type: 'ws-chunk', roomType: 'ip', to: wsId, chunk: 'data' });
        assert.ok(messages.some(message => message.type === 'ws-chunk' && message.chunk === 'data'));

        const response = await fetch(base, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${http.token}` }
        });
        assert.equal(response.status, 204);
        assert.ok(messages.some(message => message.type === 'peer-left'));
        assert.equal((await fetch(base, { headers: { Authorization: `Bearer ${http.token}` } })).status, 401);
    } finally {
        socket.terminate();
    }
});

test('HTTP signaling rejects unauthenticated messages', async () => {
    assert.equal((await fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"type":"join-ip-room"}'
    })).status, 401);
});

test('HTTP room relay delivers transfer and recovery messages in order', async () => {
    const sender = await createSession();
    const receiver = await createSession();
    try {
        await send(sender, {type: 'create-public-room'});
        const created = await poll(sender);
        const roomId = created.find(message => message.type === 'public-room-created').roomId;
        await send(receiver, {type: 'join-public-room', publicRoomId: roomId});
        await poll(receiver);
        const receiverId = receiver.messages.find(message => message.type === 'display-name').peerId;
        const types = ['text', 'request', 'header', 'ws-chunk', 'transfer-control', 'resume-transfer', 'resume-transfer-response'];
        for (const type of types) {
            await send(sender, {type, to: receiverId, roomType: 'public-id', roomId, chunk: 'YQ=='});
        }
        const relayed = await poll(receiver);
        assert.deepEqual(relayed.map(message => message.type), types);
    } finally {
        await Promise.all([sender, receiver].map(session => fetch(base, {
            method: 'DELETE', headers: {Authorization: `Bearer ${session.token}`}
        })));
    }
});

test('browser HTTP transport exchanges messages and closes its session', async () => {
    const source = readFileSync(new URL('../public/scripts/network.js', import.meta.url), 'utf8');
    const HttpConnection = runInNewContext(`${source}\nHttpConnection`, {
        fetch, URL, AbortController, console
    });

    const received = [];
    const connection = new HttpConnection(`ws://127.0.0.1:${server.address().port}/server?webrtc_supported=true`);
    const opened = new Promise((resolve, reject) => {
        connection.onopen = resolve;
        connection.onerror = reject;
    });

    connection.onmessage = event => {
        const message = JSON.parse(event.data);
        received.push(message);
        if (message.type === 'ping') connection.send(JSON.stringify({ type: 'pong' }));
    };
    try {
        await opened;
        assert.ok(received.some(message => message.type === 'display-name'));
        connection.send(JSON.stringify({ type: 'join-ip-room' }));
        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('HTTP peer discovery timed out')), 3000);
            const original = connection.onmessage;
            connection.onmessage = event => {
                original(event);
                if (JSON.parse(event.data).type === 'peers') {
                    clearTimeout(timeout);
                    resolve();
                }
            };
        });
        assert.ok(received.some(message => message.type === 'peers'));
    } finally {
        await connection.close();
        assert.equal((await fetch(base, {
            headers: { Authorization: `Bearer ${connection._token}` }
        })).status, 401);
    }
});

test('service worker passes HTTP signaling requests through without treating POST as a share target', async () => {
    const listeners = {};
    const requests = [];
    const response = { status: 204 };
    const source = readFileSync(new URL('../public/service-worker.js', import.meta.url), 'utf8');
    runInNewContext(source, {
        self: {
            addEventListener: (type, callback) => listeners[type] = callback,
            location: { href: 'https://share.example/service-worker.js' }
        },
        location: { href: 'https://share.example/service-worker.js' },
        URL, console,
        fetch: request => {
            requests.push(request);
            return Promise.resolve(response);
        }
    });

    for (const method of ['POST', 'GET', 'DELETE']) {
        const request = { url: 'https://share.example/server/http/connect', method };
        let result;
        listeners.fetch({ request, respondWith: value => result = value });
        assert.equal(await result, response);
        assert.equal(requests.at(-1), request);
    }
});

test('a failed WebSocket selects HTTP only for the local signaling server', () => {
    const source = readFileSync(new URL('../public/scripts/network.js', import.meta.url), 'utf8');
    class FailedWebSocket {}
    const ServerConnection = runInNewContext(`${source}\nServerConnection`, {
        WebSocket: FailedWebSocket,
        Events: { fire: () => {} },
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout: () => 0
    });
    const connection = Object.create(ServerConnection.prototype);
    connection._socket = new FailedWebSocket();
    connection._config = { signalingServer: false };
    connection._onError(new Error('WebSocket blocked'));
    connection._onDisconnect();
    assert.equal(connection._useHttpFallback, true);

    connection._useHttpFallback = false;
    connection._config.signalingServer = 'other.example/';
    connection._wsFailed = true;
    connection._onDisconnect();
    assert.equal(connection._useHttpFallback, false);

    connection._config.signalingServer = false;
    connection._onDisconnect();
    assert.equal(connection._useHttpFallback, false);
});
