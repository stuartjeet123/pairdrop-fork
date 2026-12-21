import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const notifications = [];
const events = [];
const storage = new Map();
const globals = {
    Events: {fire: (type, detail) => events.push({type, detail})},
    Localization: {getTranslation: key => key},
    mime: {addMissingMimeTypesToFiles: files => files},
    sessionStorage: {
        getItem: key => storage.get(key) || null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key)
    },
    location: {search: ''},
    URLSearchParams
};
globals.Events.fire = (type, detail) => {
    events.push({type, detail});
    if (type === 'notify-user') notifications.push(detail);
};

const PeersManager = runInNewContext(
    `${readFileSync(new URL('./network.js', import.meta.url), 'utf8')}\nPeersManager`,
    globals
);
const PublicRoomDialog = runInNewContext(
    `${readFileSync(new URL('./ui.js', import.meta.url), 'utf8')}\nPublicRoomDialog`,
    globals
);

test('files and text reach all connected room members, never unrelated peers', async () => {
    const sent = [];
    const makePeer = (id, roomId) => ({
        _peerId: id,
        _roomIds: {'public-id': roomId},
        requestFileTransfer: async files => sent.push([id, 'files', files]),
        sendText: text => sent.push([id, 'text', text])
    });
    const manager = Object.create(PeersManager.prototype);
    manager._roomId = 'abcde';
    manager._connectedPeerIds = new Set(['a', 'b', 'c']);
    manager.peers = {
        a: makePeer('a', 'abcde'),
        b: makePeer('b', 'abcde'),
        c: makePeer('c', 'other'),
        d: makePeer('d', 'abcde')
    };
    const files = [{name: 'sample.txt', type: 'text/plain'}];
    await manager._onFilesSelected({files, to: 'a'});
    manager._onSendText({text: 'Hello room', to: 'a'});
    assert.deepEqual(sent.map(([id, type]) => `${id}:${type}`), [
        'a:files', 'b:files', 'a:text', 'b:text'
    ]);
    assert.ok(sent.filter(([, type]) => type === 'files').every(([, , actual]) => actual[0] === files[0]));

    manager._roomId = null;
    await manager._onFilesSelected({files});
    manager._onSendText({text: 'private'});
    assert.equal(sent.length, 4);
    assert.ok(notifications.includes('notifications.join-room-first'));

    manager._roomId = 'abcde';
    manager._connectedPeerIds.clear();
    manager._onSendText({text: 'no recipients'});
    assert.ok(notifications.includes('notifications.no-room-members'));
});

test('an empty newly-created room becomes active and leaving clears it', () => {
    events.length = 0;
    storage.clear();
    const dialog = Object.create(PublicRoomDialog.prototype);
    dialog.roomId = 'abcde';
    dialog.hide = () => {};
    dialog._cleanUp = () => {};
    dialog._onPeers({roomType: 'public-id', roomId: 'abcde', peers: []});
    assert.deepEqual(events.filter(event => event.type === 'room-active').map(event => event.detail), ['abcde']);
    dialog._onPeers({roomType: 'public-id', roomId: 'abcde', peers: []});
    assert.equal(events.filter(event => event.type === 'room-active').length, 1);
    dialog._onPublicRoomLeft();
    assert.deepEqual(events.filter(event => event.type === 'room-active').map(event => event.detail), ['abcde', null]);
});

test('a new room keeps its invitation open until a device joins', () => {
    const dialog = Object.create(PublicRoomDialog.prototype);
    dialog.roomId = 'abcde';
    let hidden = 0;
    dialog.hide = () => hidden++;
    dialog._onPeers({roomType: 'public-id', roomId: 'abcde', peers: []});
    assert.equal(hidden, 0);
    dialog._onPeerJoined({roomId: 'abcde', peer: {id: 'device'}});
    assert.equal(hidden, 1);
});

test('first connection waits for explicit create or join', () => {
    storage.clear();
    const dialog = Object.create(PublicRoomDialog.prototype);
    let created = false;
    dialog._createPublicRoom = () => created = true;
    dialog._onWsConnected();
    assert.equal(created, false);
});
