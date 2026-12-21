import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {Blob, File} from 'node:buffer';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {TextEncoder} from 'node:util';
import {runInNewContext} from 'node:vm';

const events = [];
const listeners = new Map();
const globals = {
    Events: {
        fire: (type, detail) => events.push({type, detail}),
        on: (type, listener) => listeners.set(type, listener)
    },
    Localization: {getTranslation: key => key},
    FileReader: class {
        addEventListener() {}
        readAsArrayBuffer() {}
    },
    crypto: webcrypto,
    Blob,
    File,
    TextEncoder,
    PersistentStorage: {
        addedRoomSecrets: [],
        addRoomSecret(...args) {
            this.addedRoomSecrets.push(args);
            return Promise.resolve();
        },
        logBrowserNotCapable() {}
    },
    setTimeout: () => ({}),
    clearTimeout: () => {},
    document: {createElement: () => ({textContent: ''})},
    localStorage: {
        values: new Map(),
        getItem(key) { return this.values.get(key) || null; },
        setItem(key, value) { this.values.set(key, value); },
        removeItem(key) { this.values.delete(key); }
    }
};
const elements = new Map([
    ['record-transfers', {checked: false, addEventListener(type, callback) { this[type] = callback; }}],
    ['transfer-history-list', {replaceChildren(...items) { this.items = items; }}],
    ['clear-transfer-history', {addEventListener(type, callback) { this[type] = callback; }}],
    ['peer', {ui: {_displayName: () => 'Laptop'}}]
]);
globals.$ = id => elements.get(id);

const {Peer, PeersManager, RTCPeer, FileChunker} = runInNewContext(
    `${readFileSync(new URL('./network.js', import.meta.url), 'utf8')}\n({Peer, PeersManager, RTCPeer, FileChunker})`,
    globals
);
const {TransferHistory, PairDeviceDialog} = runInNewContext(
    `${readFileSync(new URL('./ui.js', import.meta.url), 'utf8')}\n({TransferHistory, PairDeviceDialog})`,
    globals
);

test('a batch reports each file, and only acknowledged files enter history', () => {
    events.length = 0;
    const peer = Object.create(Peer.prototype);
    peer._peerId = 'peer';
    peer._filesRequested = [
        {name: 'one.txt', size: 2, type: 'text/plain', slice: () => ({})},
        {name: 'two.txt', size: 3, type: 'text/plain', slice: () => ({})}
    ];
    peer._filesQueue = [];
    peer._busy = false;
    peer.sendJSON = () => {};
    peer._send = () => {};
    peer.sendFiles();
    assert.equal(peer._currentFile.name, 'one.txt');
    assert.equal(events.at(-1).detail.file.index, 1);
    peer._onFileTransferCompleted();
    assert.equal(peer._currentFile.name, 'two.txt');
    assert.equal(events.at(-1).detail.file.index, 2);
    peer._onFileTransferCompleted();
    assert.deepEqual(events.filter(e => e.type === 'file-transfer-recorded').map(e => e.detail.name), ['one.txt', 'two.txt']);
    assert.equal(peer._busy, false);
    const finalProgress = events.filter(e => e.type === 'set-progress').at(-1).detail;
    assert.equal(finalProgress.progress, 1);
    assert.equal(finalProgress.status, 'wait');
});

test('a mismatched received file is not acknowledged or saved', async () => {
    events.length = 0;
    const sent = [];
    const peer = Object.create(Peer.prototype);
    peer._peerId = 'peer';
    peer._requestAccepted = {header: [{name: 'expected.txt', size: 3}], imagesOnly: false, totalSize: 3};
    peer._filesReceived = [];
    peer._totalBytesReceived = 0;
    peer.sendJSON = message => sent.push(message);
    await assert.rejects(peer._onFileReceived({name: 'wrong.txt', size: 3}), /differ/);
    assert.equal(sent.length, 0);
    assert.equal(events.some(e => e.type === 'file-transfer-recorded'), false);
});

test('a validated received file is acknowledged and recorded', async () => {
    events.length = 0;
    const sent = [];
    const peer = Object.create(Peer.prototype);
    peer._peerId = 'peer';
    peer._requestAccepted = {header: [{name: 'good.txt', size: 3}], imagesOnly: false, totalSize: 3};
    peer._filesReceived = [];
    peer._totalBytesReceived = 0;
    peer.sendJSON = message => sent.push(message);
    await peer._onFileReceived({name: 'good.txt', size: 3});
    assert.equal(sent[0].type, 'progress');
    assert.equal(sent[1].type, 'file-transfer-complete');
    assert.equal(events.find(e => e.type === 'file-transfer-recorded').detail.direction, 'received');
    assert.equal(events.find(e => e.type === 'files-received').detail.files.length, 1);
});

test('completing a received chunk does not interrupt the connection', () => {
    events.length = 0;
    const sent = [];
    const peer = Object.create(Peer.prototype);
    peer._peerId = 'peer';
    peer._requestAccepted = {transferId: 'transfer', header: [{name: 'good.txt', size: 3}], imagesOnly: false, totalSize: 3};
    peer._receivedFileCount = 1;
    peer._filesReceived = [];
    peer._totalBytesReceived = 0;
    peer._lastProgress = 0;
    peer.sendJSON = message => sent.push(message);
    peer._createFileDigester({name: 'good.txt', size: 3, mime: 'text/plain'});
    assert.doesNotThrow(() => peer._onChunkReceived(new Uint8Array([1, 2, 3]).buffer));
    assert.equal(peer._digester, null);
    assert.equal(events.find(e => e.type === 'files-received').detail.files[0].name, 'good.txt');
    assert.deepEqual(sent.map(message => message.type), ['progress', 'file-transfer-complete']);
    assert.equal(sent[0].progress, 1);
});

test('history remains off by default, keeps only metadata, and disabling deletes it', () => {
    globals.localStorage.values.clear();
    const history = new TransferHistory();
    listeners.get('file-transfer-recorded')({detail: {peerId: 'peer', name: '<img src=x>', direction: 'sent'}});
    assert.equal(globals.localStorage.getItem('transfer_history'), null);
    elements.get('record-transfers').checked = true;
    elements.get('record-transfers').change();
    listeners.get('file-transfer-recorded')({detail: {peerId: 'peer', name: '<img src=x>', direction: 'sent'}});
    const saved = JSON.parse(globals.localStorage.getItem('transfer_history'));
    assert.equal(saved[0].peer, 'Laptop');
    assert.equal(saved[0].name, '<img src=x>');
    assert.match(elements.get('transfer-history-list').items[0].textContent, /<img src=x>/);
    elements.get('record-transfers').checked = false;
    elements.get('record-transfers').change();
    assert.equal(globals.localStorage.getItem('transfer_history'), null);
    assert.equal(history.entries.length, 0);
});

test('history retains only the latest 25 entries and can be cleared while enabled', () => {
    globals.localStorage.values.clear();
    const history = new TransferHistory();
    elements.get('record-transfers').checked = true;
    elements.get('record-transfers').change();
    for (let i = 0; i < 30; i++) {
        listeners.get('file-transfer-recorded')({detail: {peerId: 'peer', name: `${i}.txt`, direction: 'sent'}});
    }
    assert.equal(history.entries.length, 25);
    assert.equal(history.entries[0].name, '29.txt');
    elements.get('clear-transfer-history').click();
    assert.equal(globals.localStorage.getItem('transfer_history'), null);
    assert.equal(elements.get('record-transfers').checked, true);
});

test('disabling history in another tab prevents further recording', () => {
    globals.localStorage.values.clear();
    const history = new TransferHistory();
    elements.get('record-transfers').checked = true;
    elements.get('record-transfers').change();
    globals.localStorage.removeItem('transfer_history_enabled');
    globals.localStorage.removeItem('transfer_history');
    listeners.get('storage')({key: 'transfer_history_enabled'});
    listeners.get('file-transfer-recorded')({detail: {peerId: 'peer', name: 'private.txt', direction: 'sent'}});
    assert.equal(elements.get('record-transfers').checked, false);
    assert.equal(history.entries.length, 0);
    assert.equal(globals.localStorage.getItem('transfer_history'), null);
});

test('interrupted files can be retried after reconnect without resending completed files', async () => {
    events.length = 0;
    const manager = Object.create(PeersManager.prototype);
    manager._retryTransfers = new Map();
    manager.peers = {};
    manager._connectedPeerIds = new Set(['peer']);
    const interrupted = {name: 'interrupted.bin'};
    const queued = {name: 'queued.bin'};
    manager._rememberRetryFiles('peer', [interrupted, queued]);
    manager._rememberRetryFiles('peer', [interrupted]);
    assert.deepEqual(Array.from(manager._retryTransfers.get('peer').files, file => file.name), ['interrupted.bin', 'queued.bin']);

    let retried;
    manager.peers.peer = {requestFileTransfer: async files => retried = files};
    await manager._onRetryTransfer('peer');
    assert.deepEqual(Array.from(retried, file => file.name), ['interrupted.bin', 'queued.bin']);
    assert.equal(manager._retryTransfers.has('peer'), false);
    assert.ok(events.some(e => e.type === 'transfer-retry-started'));
});

test('a failed retry remains available for another attempt', async () => {
    events.length = 0;
    const manager = Object.create(PeersManager.prototype);
    manager._retryTransfers = new Map();
    manager.peers = {peer: {requestFileTransfer: async () => { throw new Error('offline'); }}};
    manager._connectedPeerIds = new Set(['peer']);
    const file = {name: 'retry.bin'};
    manager._rememberRetryFiles('peer', [file]);
    await manager._onRetryTransfer('peer');
    assert.equal(manager._retryTransfers.get('peer').files[0], file);
    assert.ok(events.some(e => e.type === 'notify-user' && e.detail === 'notifications.retry-transfer-error'));
});

test('disconnect recovery retains only the active and queued files', () => {
    const manager = Object.create(PeersManager.prototype);
    manager._retryTransfers = new Map();
    manager._resumeTransfers = new Map();
    manager._connectedPeerIds = new Set(['peer']);
    const current = {name: 'current.bin'};
    const queued = {name: 'queued.bin'};
    const resumeState = {role: 'sender'};
    manager.peers = {peer: {
        _currentFile: current,
        _filesQueue: [queued],
        _filesRequested: [{name: 'already-completed.bin'}],
        _getResumeState: () => resumeState
    }};
    manager._onPeerDisconnected('peer');
    assert.deepEqual(Array.from(manager._retryTransfers.get('peer').files, file => file.name), ['current.bin', 'queued.bin']);
    assert.equal(manager._resumeTransfers.get('peer').state, resumeState);
    assert.equal(manager.peers.peer, undefined);
});

test('clipboard sharing targets only a connected paired device', () => {
    events.length = 0;
    const sent = [];
    const manager = Object.create(PeersManager.prototype);
    manager._connectedPeerIds = new Set(['paired']);
    manager.peers = {
        paired: {_peerId: 'paired', _roomIds: {secret: 'secret'}, _isPaired: () => true, sendText: text => sent.push(text)},
        unpaired: {_peerId: 'unpaired', _roomIds: {}, _isPaired: () => false, sendText: text => sent.push(text)}
    };
    manager._onSendClipboardToPeer({roomSecret: 'secret', text: 'shared text'});
    manager._onSendClipboardToPeer({roomSecret: 'missing', text: 'not sent'});
    assert.deepEqual(sent, ['shared text']);
    assert.ok(events.some(e => e.type === 'notify-user' && e.detail === 'notifications.clipboard-peer-unavailable'));
});

test('resume negotiation continues at the receiver offset and reports prior files', () => {
    const sent = [];
    const receiver = Object.create(Peer.prototype);
    receiver._peerId = 'peer';
    receiver._requestAccepted = {
        transferId: 'transfer',
        header: [{name: 'current.bin', size: 12}, {name: 'queued.bin', size: 3}]
    };
    receiver._digester = {_bytesReceived: 7, _name: 'current.bin', _size: 12};
    receiver._receivedFileCount = 3;
    receiver.sendJSON = message => sent.push(message);

    receiver._onResumeTransfer({transferId: 'transfer', name: 'current.bin', size: 12});

    assert.equal(sent[0].type, 'resume-transfer-response');
    assert.equal(sent[0].accepted, true);
    assert.equal(sent[0].offset, 7);
    assert.equal(sent[0].completedCount, 1);
});

test('resume starts from byte zero when the receiver accepted but had no file header yet', () => {
    const sent = [];
    const receiver = Object.create(Peer.prototype);
    receiver._requestAccepted = {
        transferId: 'transfer',
        header: [{name: 'current.bin', size: 12}]
    };
    receiver.sendJSON = message => sent.push(message);

    receiver._onResumeTransfer({transferId: 'transfer', name: 'current.bin', size: 12});

    assert.equal(sent[0].accepted, true);
    assert.equal(sent[0].offset, 0);
});

test('restoring partial receive state rebinds completion to the new peer', async () => {
    const previousPeer = Object.create(Peer.prototype);
    previousPeer._requestAccepted = {
        transferId: 'transfer',
        header: [{name: 'current.bin', size: 4}],
        totalSize: 4
    };
    previousPeer._digester = {_bytesReceived: 2, _callback: () => assert.fail('stale peer callback used')};
    previousPeer._totalBytesReceived = 0;
    previousPeer._receivedFileCount = 1;
    previousPeer._filesReceived = [];
    const state = previousPeer._getResumeState();
    const sent = [];
    const restoredPeer = Object.create(Peer.prototype);
    restoredPeer._peerId = 'peer';
    restoredPeer.sendJSON = message => sent.push(message);
    restoredPeer._restoreResumeState(state);

    await restoredPeer._digester._callback({name: 'current.bin', size: 4});

    assert.equal(sent[1].type, 'file-transfer-complete');
    assert.ok(events.some(e => e.type === 'files-received'));
});

test('resume falls back to a fresh request when receiver state is missing', () => {
    const alreadyCompleted = {name: 'completed.bin'};
    const file = {name: 'current.bin'};
    const queued = {name: 'queued.bin'};
    let requested;
    const sender = Object.create(Peer.prototype);
    sender._resumeAwaiting = true;
    sender._transferId = 'transfer';
    sender._currentFile = file;
    sender._filesQueue = [queued];
    sender._transferFiles = [alreadyCompleted, file, queued];
    sender._fileIndex = 1;
    sender.requestFileTransfer = async files => requested = files;

    sender._onResumeTransferResponse({transferId: 'transfer', accepted: false});

    assert.equal([...requested].map(item => item.name).join(','), 'completed.bin,current.bin,queued.bin');
    assert.equal(sender._currentFile, null);
});

test('a completed receiver file is acknowledged during resume negotiation', () => {
    const sent = [];
    const receiver = Object.create(Peer.prototype);
    receiver._lastCompletedTransferId = 'transfer';
    receiver._lastCompletedFileCount = 2;
    receiver.sendJSON = message => sent.push(message);

    receiver._onResumeTransfer({transferId: 'transfer', name: 'done.bin', size: 12});

    assert.equal(sent[0].accepted, true);
    assert.equal(sent[0].completedCount, 2);
});

test('pause waits for the current partition acknowledgement and resume continues', () => {
    events.length = 0;
    const sent = [];
    let partitionsRead = 0;
    const sender = Object.create(Peer.prototype);
    sender._peerId = 'peer';
    sender._transferId = 'transfer';
    sender._currentFile = {name: 'current.bin', size: 10};
    sender._fileIndex = 1;
    sender._fileCount = 1;
    sender._awaitingPartitionAck = true;
    sender._pauseRequested = true;
    sender._chunker = {isFileEnd: () => false, nextPartition: () => partitionsRead++};
    sender.sendJSON = message => sent.push(message);

    sender._onPartitionReceived({transferId: 'transfer'});
    assert.equal(partitionsRead, 0);

    sender.requestTransferControl('resume', 'transfer');

    assert.equal(partitionsRead, 1);
    assert.equal(sent[0].action, 'resume');
    assert.equal(events.at(-1).detail.status, 'transfer');
});

test('cancelling a transfer clears active receive state and tells the peer', () => {
    const sent = [];
    const receiver = Object.create(Peer.prototype);
    receiver._peerId = 'peer';
    receiver._requestAccepted = {transferId: 'transfer', header: [{name: 'file.bin', size: 4}]};
    receiver._digester = {_buffer: [new Uint8Array([1, 2])]};
    receiver._filesReceived = [{name: 'earlier.bin'}];
    receiver._busy = true;
    receiver._transferProgress = 0.5;
    receiver.sendJSON = message => sent.push(message);

    assert.equal(receiver.requestTransferControl('cancel', 'transfer'), true);

    assert.equal(sent[0].type, 'transfer-control');
    assert.equal(sent[0].action, 'cancel');
    assert.equal(receiver._requestAccepted, null);
    assert.equal(receiver._digester, null);
    assert.equal(receiver._filesReceived.length, 0);
    assert.equal(receiver._busy, false);
});

test('the chunker starts reading from the requested byte offset', () => {
    let requestedSlice;
    const reader = {
        addEventListener(type, callback) { this.onLoad = callback; },
        readAsArrayBuffer(blob) {
            this.onLoad({target: {result: new ArrayBuffer(blob.size)}});
        }
    };
    globals.FileReader = class { constructor() { return reader; } };
    const chunks = [];
    const file = {
        size: 10,
        slice(start, end) {
            requestedSlice = [start, end];
            return {size: Math.min(end, this.size) - start};
        }
    };
    const chunker = new FileChunker(file, chunk => chunks.push(chunk), () => {}, 6);

    chunker.nextPartition();

    assert.equal(requestedSlice[0], 6);
    assert.equal(chunks[0].byteLength, 4);
});

test('RTC verification hashes are identical for caller and callee', async () => {
    const caller = Object.create(RTCPeer.prototype);
    caller._isCaller = true;
    caller._conn = {
        localDescription: {sdp: 'a=fingerprint:sha-256 caller'},
        remoteDescription: {sdp: 'a=fingerprint:sha-256 callee'}
    };
    const callee = Object.create(RTCPeer.prototype);
    callee._isCaller = false;
    callee._conn = {
        localDescription: {sdp: 'a=fingerprint:sha-256 callee'},
        remoteDescription: {sdp: 'a=fingerprint:sha-256 caller'}
    };

    const [callerHash, calleeHash] = await Promise.all([
        caller.getConnectionHash(),
        callee.getConnectionHash()
    ]);

    assert.equal(callerHash, calleeHash);
    assert.match(callerHash, /^[a-f0-9]{64}$/);
});

test('pairing requires an available code for verified confirmation', async () => {
    globals.PersistentStorage.addedRoomSecrets.length = 0;
    const dialog = {
        pendingPair: {peerId: 'peer', roomSecret: 'secret', displayName: 'Laptop', deviceName: 'Laptop'},
        connectionHashes: {},
        _evaluateNumberRoomSecrets() {},
        _cleanUp() {},
        hide() {}
    };

    PairDeviceDialog.prototype._confirmPairing.call(dialog, true);
    assert.equal(globals.PersistentStorage.addedRoomSecrets.length, 0);

    dialog.connectionHashes.peer = 'a'.repeat(64);
    PairDeviceDialog.prototype._confirmPairing.call(dialog, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(globals.PersistentStorage.addedRoomSecrets.length, 1);
});
