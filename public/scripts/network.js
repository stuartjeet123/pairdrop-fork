class ServerConnection {

    constructor() {
        Events.on('pagehide', _ => this._disconnect());
        Events.on(window.visibilityChangeEvent, _ => this._onVisibilityChange());

        if (navigator.connection) {
            navigator.connection.addEventListener('change', _ => this._reconnect());
        }

        Events.on('room-secrets', e => this.send({ type: 'room-secrets', roomSecrets: e.detail }));
        Events.on('room-secrets-deleted', e => this.send({ type: 'room-secrets-deleted', roomSecrets: e.detail}));
        Events.on('regenerate-room-secret', e => this.send({ type: 'regenerate-room-secret', roomSecret: e.detail}));
        Events.on('pair-device-initiate', _ => this._onPairDeviceInitiate());
        Events.on('pair-device-join', e => this._onPairDeviceJoin(e.detail));
        Events.on('pair-device-cancel', _ => this.send({ type: 'pair-device-cancel' }));

        Events.on('create-public-room', _ => this._onCreatePublicRoom());
        Events.on('join-public-room', e => this._onJoinPublicRoom(e.detail.roomId, e.detail.createIfInvalid));
        Events.on('leave-public-room', _ => this._onLeavePublicRoom());

        Events.on('offline', _ => clearTimeout(this._reconnectTimer));
        Events.on('online', _ => this._connect());

        this._getConfig().then(() => this._connect());
    }

    _getConfig() {
        console.log("Loading config...")
        return new Promise((resolve, reject) => {
            let xhr = new XMLHttpRequest();
            xhr.addEventListener("load", () => {
                if (xhr.status === 200) {
                    // Config received
                    let config = JSON.parse(xhr.responseText);
                    console.log("Config loaded:", config)
                    this._config = config;
                    Events.fire('config', config);
                    resolve()
                } else if (xhr.status < 200 || xhr.status >= 300) {
                    retry(xhr);
                }
            })

            xhr.addEventListener("error", _ => {
                retry(xhr);
            });

            function retry(request) {
                setTimeout(function () {
                    openAndSend(request)
                }, 1000)
            }

            function openAndSend() {
                xhr.open('GET', 'config');
                xhr.send();
            }

            openAndSend(xhr);
        })
    }

    _setWsConfig(wsConfig) {
        this._wsConfig = wsConfig;
        Events.fire('ws-config', wsConfig);
    }

    _connect() {
        clearTimeout(this._reconnectTimer);
        if (this._isConnected() || this._isConnecting() || this._isOffline()) return;
        if (this._isReconnect) {
            Events.fire('notify-user', {
                message: Localization.getTranslation("notifications.connecting"),
                persistent: true
            });
        }
        const ws = this._useHttpFallback
            ? new HttpConnection(this._endpoint())
            : new WebSocket(this._endpoint());
        ws.binaryType = 'arraybuffer';
        ws.onopen = _ => this._onOpen();
        ws.onmessage = e => this._onMessage(e.data);
        ws.onclose = _ => this._onDisconnect();
        ws.onerror = e => this._onError(e);
        this._socket = ws;
    }

    _onOpen() {
        console.log('WS: server connected');
        Events.fire('ws-connected');
        if (this._isReconnect) Events.fire('notify-user', Localization.getTranslation("notifications.connected"));
    }

    _onPairDeviceInitiate() {
        if (!this._isConnected()) {
            Events.fire('notify-user', Localization.getTranslation("notifications.online-requirement-pairing"));
            return;
        }
        this.send({ type: 'pair-device-initiate' });
    }

    _onPairDeviceJoin(pairKey) {
        if (!this._isConnected()) {
            setTimeout(() => this._onPairDeviceJoin(pairKey), 1000);
            return;
        }
        this.send({ type: 'pair-device-join', pairKey: pairKey });
    }

    _onCreatePublicRoom() {
        if (!this._isConnected()) {
            Events.fire('notify-user', Localization.getTranslation("notifications.online-requirement-public-room"));
            return;
        }
        this.send({ type: 'create-public-room' });
    }

    _onJoinPublicRoom(roomId, createIfInvalid) {
        if (!this._isConnected()) {
            setTimeout(() => this._onJoinPublicRoom(roomId, createIfInvalid), 1000);
            return;
        }
        this.send({ type: 'join-public-room', publicRoomId: roomId, createIfInvalid: createIfInvalid });
    }

    _onLeavePublicRoom() {
        if (!this._isConnected()) {
            setTimeout(() => this._onLeavePublicRoom(), 1000);
            return;
        }
        this.send({ type: 'leave-public-room' });
    }

    _onMessage(msg) {
        msg = JSON.parse(msg);
        if (msg.type !== 'ping') console.log('WS receive:', msg);
        switch (msg.type) {
            case 'ws-config':
                this._setWsConfig(msg.wsConfig);
                break;
            case 'peers':
                this._onPeers(msg);
                break;
            case 'peer-joined':
                Events.fire('peer-joined', msg);
                break;
            case 'peer-left':
                Events.fire('peer-left', msg);
                break;
            case 'signal':
                Events.fire('signal', msg);
                break;
            case 'ping':
                this.send({ type: 'pong' });
                break;
            case 'display-name':
                this._onDisplayName(msg);
                break;
            case 'pair-device-initiated':
                Events.fire('pair-device-initiated', msg);
                break;
            case 'pair-device-joined':
                Events.fire('pair-device-joined', msg);
                break;
            case 'pair-device-join-key-invalid':
                Events.fire('pair-device-join-key-invalid');
                break;
            case 'pair-device-canceled':
                Events.fire('pair-device-canceled', msg.pairKey);
                break;
            case 'join-key-rate-limit':
                Events.fire('notify-user', Localization.getTranslation("notifications.rate-limit-join-key"));
                break;
            case 'secret-room-deleted':
                Events.fire('secret-room-deleted', msg.roomSecret);
                break;
            case 'room-secret-regenerated':
                Events.fire('room-secret-regenerated', msg);
                break;
            case 'public-room-id-invalid':
                Events.fire('public-room-id-invalid', msg.publicRoomId);
                break;
            case 'public-room-created':
                Events.fire('public-room-created', msg.roomId);
                break;
            case 'public-room-left':
                Events.fire('public-room-left');
                break;
            case 'request':
            case 'header':
            case 'partition':
            case 'partition-received':
            case 'progress':
            case 'files-transfer-response':
            case 'resume-transfer':
            case 'resume-transfer-response':
            case 'transfer-control':
            case 'file-transfer-complete':
            case 'message-transfer-complete':
            case 'text':
            case 'display-name-changed':
            case 'ws-chunk':
                // ws-fallback
                if (this._wsConfig.wsFallback) {
                    Events.fire('ws-relay', JSON.stringify(msg));
                }
                else {
                    console.log("WS receive: message type is for websocket fallback only but websocket fallback is not activated on this instance.")
                }
                break;
            default:
                console.error('WS receive: unknown message type', msg);
        }
    }

    send(msg) {
        if (!this._isConnected()) return;
        if (msg.type !== 'pong') console.log("WS send:", msg)
        this._socket.send(JSON.stringify(msg));
    }

    _onPeers(msg) {
        Events.fire('peers', msg);
    }

    _onDisplayName(msg) {
        // Add peerId and peerIdHash to sessionStorage to authenticate as the same device on page reload
        sessionStorage.setItem('peer_id', msg.peerId);
        sessionStorage.setItem('peer_id_hash', msg.peerIdHash);

        // Add peerId to localStorage to mark it for other PairDrop tabs on the same browser
        BrowserTabsConnector
            .addPeerIdToLocalStorage()
            .then(peerId => {
                if (!peerId) return;
                console.log("successfully added peerId to localStorage");

                PersistentStorage.getAllRoomSecrets()
                    .then(roomSecrets => {
                        Events.fire('room-secrets', roomSecrets);
                    });
            });

        Events.fire('display-name', msg);
    }

    _endpoint() {
        const protocol = location.protocol.startsWith('https') ? 'wss' : 'ws';
        // Check whether the instance specifies another signaling server otherwise use the current instance for signaling
        let wsServerDomain = this._config.signalingServer
            ? this._config.signalingServer
            : location.host + location.pathname;

        let wsUrl = new URL(protocol + '://' + wsServerDomain + 'server');

        wsUrl.searchParams.append('webrtc_supported', window.isRtcSupported ? 'true' : 'false');

        const peerId = sessionStorage.getItem('peer_id');
        const peerIdHash = sessionStorage.getItem('peer_id_hash');
        if (peerId && peerIdHash) {
            wsUrl.searchParams.append('peer_id', peerId);
            wsUrl.searchParams.append('peer_id_hash', peerIdHash);
        }

        return wsUrl.toString();
    }

    _disconnect() {
        this.send({ type: 'disconnect' });

        const peerId = sessionStorage.getItem('peer_id');
        BrowserTabsConnector
            .removePeerIdFromLocalStorage(peerId)
            .then(_ => {
                console.log("successfully removed peerId from localStorage");
            });

        if (!this._socket) return;

        this._socket.onclose = null;
        this._socket.close();
        this._socket = null;
        Events.fire('ws-disconnected');
        this._isReconnect = true;
    }

    _onDisconnect() {
        console.log('WS: server disconnected');
        if (this._socket instanceof WebSocket && this._wsFailed && !this._config.signalingServer) {
            this._useHttpFallback = true;
            console.warn('WebSocket unavailable; using HTTP signaling.');
        }
        this._wsFailed = false;
        setTimeout(() => {
            this._isReconnect = true;
            Events.fire('ws-disconnected');
            this._reconnectTimer = setTimeout(() => this._connect(), 1000);
        }, 100); //delay for 100ms to prevent flickering on page reload
    }

    _onVisibilityChange() {
        if (window.hiddenProperty) return;
        this._connect();
    }

    _isConnected() {
        return this._socket && this._socket.readyState === this._socket.OPEN;
    }

    _isConnecting() {
        return this._socket && this._socket.readyState === this._socket.CONNECTING;
    }

    _isOffline() {
        return !navigator.onLine;
    }

    _onError(e) {
        console.error(e);
        if (this._socket instanceof WebSocket) this._wsFailed = true;
    }

    _reconnect() {
        this._disconnect();
        this._connect();
    }
}

class HttpConnection {
    constructor(endpoint) {
        const url = new URL(endpoint);
        url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
        url.pathname += '/http';
        this._url = url;
        this.readyState = this.CONNECTING = 0;
        this.OPEN = 1;
        this.CLOSED = 3;
        this._sendChain = Promise.resolve();
        this._controller = new AbortController();
        this._start();
    }

    async _start() {
        try {
            const connectUrl = new URL(this._url);
            connectUrl.pathname += '/connect';
            const response = await fetch(connectUrl, { method: 'POST', cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP signaling: ${response.status}`);
            const { token, messages } = await response.json();
            if (this.readyState === this.CLOSED) return;
            this._token = token;
            this.readyState = this.OPEN;
            this.onopen();
            for (const message of messages) this.onmessage({ data: JSON.stringify(message) });
            while (this.readyState === this.OPEN) {
                const response = await fetch(this._url, {
                    headers: { Authorization: `Bearer ${token}` },
                    cache: 'no-store',
                    signal: this._controller.signal
                });
                if (!response.ok) throw new Error(`HTTP signaling poll: ${response.status}`);
                for (const message of await response.json()) {
                    if (this.readyState !== this.OPEN) break;
                    this.onmessage({ data: JSON.stringify(message) });
                }
            }
        } catch (error) {
            if (this.readyState === this.CLOSED) return;
            console.error(error);
            this.onerror(error);
            this.readyState = this.CLOSED;
            this.onclose();
        }
    }

    send(message) {
        this._sendChain = this._sendChain.then(async () => {
            if (this.readyState !== this.OPEN) return;
            const response = await fetch(this._url, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${this._token}`,
                    'Content-Type': 'application/json'
                },
                body: message
            });
            if (!response.ok) throw new Error(`HTTP signaling send: ${response.status}`);
        }).catch(error => {
            if (this.readyState === this.CLOSED) return;
            console.error(error);
            this.onerror(error);
            this.close();
            this.onclose();
        });
    }

    close() {
        this.readyState = this.CLOSED;
        this._controller.abort();
        if (this._token) {
            return fetch(this._url, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${this._token}` },
                keepalive: true
            }).catch(error => console.error('HTTP signaling disconnect failed:', error));
        }
    }
}

class Peer {

    constructor(serverConnection, isCaller, peerId, roomType, roomId) {
        this._server = serverConnection;
        this._isCaller = isCaller;
        this._peerId = peerId;

        this._roomIds = {};
        this._updateRoomIds(roomType, roomId);

        this._filesQueue = [];
        this._busy = false;

        // evaluate auto accept
        this._evaluateAutoAccept();
    }

    sendJSON(message) {
        this._send(JSON.stringify(message));
    }

    // Is overwritten in expanding classes
    _send(message) {}

    sendDisplayName(displayName) {
        this.sendJSON({type: 'display-name-changed', displayName: displayName});
    }

    _isSameBrowser() {
        return BrowserTabsConnector.peerIsSameBrowser(this._peerId);
    }

    _isPaired() {
        return !!this._roomIds['secret'];
    }

    _getPairSecret() {
        return this._roomIds['secret'];
    }

    _regenerationOfPairSecretNeeded() {
        return this._getPairSecret() && this._getPairSecret().length !== 256
    }

    _getRoomTypes() {
        return Object.keys(this._roomIds);
    }

    _updateRoomIds(roomType, roomId) {
        const roomTypeIsSecret = roomType === "secret";
        const roomIdIsNotPairSecret = this._getPairSecret() !== roomId;

        // if peer is another browser tab, peer is not identifiable with roomSecret as browser tabs share all roomSecrets
        // -> do not delete duplicates and do not regenerate room secrets
        if (!this._isSameBrowser()
            && roomTypeIsSecret
            && this._isPaired()
            && roomIdIsNotPairSecret) {
            // multiple roomSecrets with same peer -> delete old roomSecret
            PersistentStorage
                .deleteRoomSecret(this._getPairSecret())
                .then(deletedRoomSecret => {
                    if (deletedRoomSecret) console.log("Successfully deleted duplicate room secret with same peer: ", deletedRoomSecret);
                });
        }

        this._roomIds[roomType] = roomId;

        if (!this._isSameBrowser()
            &&  roomTypeIsSecret
            &&  this._isPaired()
            &&  this._regenerationOfPairSecretNeeded()
            &&  this._isCaller) {
            // increase security by initiating the increase of the roomSecret length
            // from 64 chars (<v1.7.0) to 256 chars (v1.7.0+)
            console.log('RoomSecret is regenerated to increase security')
            Events.fire('regenerate-room-secret', this._getPairSecret());
        }
    }

    _removeRoomType(roomType) {
        delete this._roomIds[roomType];

        Events.fire('room-type-removed', {
            peerId: this._peerId,
            roomType: roomType
        });
    }

    _evaluateAutoAccept() {
        if (!this._isPaired()) {
            this._setAutoAccept(false);
            return;
        }

        PersistentStorage
            .getRoomSecretEntry(this._getPairSecret())
            .then(roomSecretEntry => {
                const autoAccept = roomSecretEntry
                    ? roomSecretEntry.entry.auto_accept
                    : false;
                this._setAutoAccept(autoAccept);
            })
            .catch(_ => {
                this._setAutoAccept(false);
            });
    }

    _setAutoAccept(autoAccept) {
        this._autoAccept = !this._isSameBrowser()
            ? autoAccept
            : false;
    }

    async requestFileTransfer(files, transferId = `${Date.now()}-${Math.random().toString(36).slice(2)}`, paused = false) {
        let header = [];
        let totalSize = 0;
        let imagesOnly = true
        for (let i=0; i<files.length; i++) {
            Events.fire('set-progress', {peerId: this._peerId, progress: 0.8*i/files.length, status: 'prepare'})
            header.push({
                name: files[i].name,
                mime: files[i].type,
                size: files[i].size
            });
            totalSize += files[i].size;
            if (files[i].type.split('/')[0] !== 'image') imagesOnly = false;
        }

        Events.fire('set-progress', {peerId: this._peerId, progress: 0.8, status: 'prepare'})

        let dataUrl = '';
        if (files[0].type.split('/')[0] === 'image') {
            try {
                dataUrl = await getThumbnailAsDataUrl(files[0], 400, null, 0.9);
            } catch (e) {
                console.error(e);
            }
        }

        Events.fire('set-progress', {peerId: this._peerId, progress: 1, status: 'prepare'})

        this._filesRequested = files;
        this._transferFiles = [...files];
        this._pendingTransferId = transferId;
        this._pauseRequested = paused;

        this.sendJSON({type: 'request',
            transferId: transferId,
            header: header,
            totalSize: totalSize,
            imagesOnly: imagesOnly,
            thumbnailDataUrl: dataUrl
        });
        Events.fire('set-progress', {peerId: this._peerId, progress: 0, status: 'wait'})
    }

    async sendFiles() {
        this._fileCount = this._filesRequested.length;
        this._fileIndex = 0;
        this._transferId = this._pendingTransferId;
        this._pendingTransferId = null;
        for (let i=0; i<this._filesRequested.length; i++) {
            this._filesQueue.push(this._filesRequested[i]);
        }
        this._filesRequested = null
        if (this._busy) return;
        this._dequeueFile();
    }

    _dequeueFile() {
        this._busy = true;
        const file = this._filesQueue.shift();
        this._sendFile(file);
    }

    async _sendFile(file, offset = 0, isResume = false) {
        this._currentFile = file;
        if (!isResume) this._fileIndex++;
        this._transferProgress = 0;
        Events.fire('set-progress', {peerId: this._peerId, progress: 0,
            status: this._pauseRequested ? 'paused' : 'transfer',
            file: {name: file.name, index: this._fileIndex, count: this._fileCount},
            transferId: this._transferId});
        this.sendJSON({
            type: 'header',
            size: file.size,
            name: file.name,
            mime: file.type,
            transferId: this._transferId,
            resume: isResume,
            resumeOffset: offset
        });
        this._chunker = new FileChunker(file,
            chunk => this._send(chunk),
            partitionOffset => this._onPartitionEnd(partitionOffset),
            offset);
        if (this._pauseRequested) {
            this.sendJSON({type: 'transfer-control', action: 'pause', transferId: this._transferId});
        } else {
            this._chunker.nextPartition();
        }
    }

    _onPartitionEnd(offset) {
        this._awaitingPartitionAck = true;
        this.sendJSON({type: 'partition', offset, transferId: this._transferId});
    }

    _onReceivedPartitionEnd(message) {
        this.sendJSON({type: 'partition-received', offset: message.offset, transferId: message.transferId});
    }

    _onPartitionReceived(message) {
        if (message.transferId && message.transferId !== this._transferId) return;
        this._awaitingPartitionAck = false;
        this._sendNextPartition();
    }

    _sendNextPartition() {
        if (this._pauseRequested || !this._chunker || this._chunker.isFileEnd()) return;
        this._chunker.nextPartition();
    }

    _sendProgress(progress) {
        this.sendJSON({ type: 'progress', progress: progress });
    }

    _onMessage(message) {
        if (this._roomIds['public-id'] !== this._server.activeRoomId || !this._server.activeRoomId) return;
        if (typeof message !== 'string') {
            this._onChunkReceived(message);
            return;
        }
        const messageJSON = JSON.parse(message);
        switch (messageJSON.type) {
            case 'request':
                this._onFilesTransferRequest(messageJSON);
                break;
            case 'resume-transfer':
                this._onResumeTransfer(messageJSON);
                break;
            case 'resume-transfer-response':
                this._onResumeTransferResponse(messageJSON);
                break;
            case 'transfer-control':
                this._onTransferControl(messageJSON);
                break;
            case 'header':
                this._onFileHeader(messageJSON);
                break;
            case 'partition':
                this._onReceivedPartitionEnd(messageJSON);
                break;
            case 'partition-received':
                this._onPartitionReceived(messageJSON);
                break;
            case 'progress':
                this._onDownloadProgress(messageJSON.progress);
                break;
            case 'files-transfer-response':
                this._onFileTransferRequestResponded(messageJSON);
                break;
            case 'file-transfer-complete':
                this._onFileTransferCompleted();
                break;
            case 'message-transfer-complete':
                this._onMessageTransferCompleted();
                break;
            case 'text':
                this._onTextReceived(messageJSON);
                break;
            case 'display-name-changed':
                this._onDisplayNameChanged(messageJSON);
                break;
        }
    }

    _onFilesTransferRequest(request) {
        if (this._requestPending) {
            // Only accept one request at a time per peer
            this.sendJSON({type: 'files-transfer-response', accepted: false});
            return;
        }
        if (window.iOS && request.totalSize >= 200*1024*1024) {
            // iOS Safari can only put 400MB at once to memory.
            // Request to send them in chunks of 200MB instead:
            this.sendJSON({type: 'files-transfer-response', accepted: false, reason: 'ios-memory-limit'});
            return;
        }

        this._requestPending = request;

        if (this._autoAccept) {
            // auto accept if set via Edit Paired Devices Dialog
            this._respondToFileTransferRequest(true);
            return;
        }

        // default behavior: show user transfer request
        Events.fire('files-transfer-request', {
            request: request,
            peerId: this._peerId
        });
    }

    _respondToFileTransferRequest(accepted) {
        this.sendJSON({type: 'files-transfer-response', accepted: accepted});
        if (accepted) {
            this._requestAccepted = this._requestPending;
            this._totalBytesReceived = 0;
            this._receivedFileCount = this._requestAccepted.header.length;
            this._busy = true;
            this._filesReceived = [];
            this._lastCompletedTransferId = null;
            this._lastCompletedFileCount = 0;
            this._resumeStateRole = null;
            this._pauseRequested = false;
        }
        this._requestPending = null;
    }

    _onFileHeader(header) {
        if (this._requestAccepted && this._requestAccepted.header.length) {
            Events.fire('set-progress', {peerId: this._peerId, progress: 0, status: 'transfer',
                file: {name: header.name, index: this._receivedFileCount - this._requestAccepted.header.length + 1,
                    count: this._receivedFileCount}, transferId: this._requestAccepted.transferId});
            this._lastProgress = 0;
            const requestedHeader = this._requestAccepted.header[0];
            if (header.resume) {
                if (header.transferId !== this._requestAccepted.transferId
                    || header.size !== requestedHeader.size
                    || header.name !== requestedHeader.name
                    || (this._digester && header.resumeOffset !== this._digester._bytesReceived)
                    || (!this._digester && header.resumeOffset !== 0)) {
                    this._abortTransfer();
                }
                if (!this._digester) this._createFileDigester(header);
            } else {
                if (header.size !== requestedHeader.size || header.name !== requestedHeader.name) {
                    this._abortTransfer();
                }
                this._createFileDigester(header);
            }
        }
    }

    _createFileDigester(header) {
        this._digester = new FileDigester({size: header.size, name: header.name, mime: header.mime},
            this._requestAccepted.totalSize,
            this._totalBytesReceived,
            fileBlob => this._onFileReceived(fileBlob)
        );
    }

    _onResumeTransfer(message) {
        let accepted = false;
        let offset = 0;
        let completedCount = 0;
        if (this._requestAccepted?.transferId === message.transferId
            && this._requestAccepted.header[0]?.name === message.name
            && this._requestAccepted.header[0]?.size === message.size) {
            accepted = true;
            offset = this._digester?._bytesReceived || 0;
            completedCount = this._receivedFileCount - this._requestAccepted.header.length;
        } else if (this._lastCompletedTransferId === message.transferId) {
            accepted = true;
            completedCount = this._lastCompletedFileCount;
        }
        if (accepted) this._pauseRequested = this._pauseRequested || !!message.paused;
        this._resumeStateRole = null;
        if (!accepted && this._requestAccepted?.transferId === message.transferId) {
            this._requestAccepted = null;
            this._digester = null;
            this._filesReceived = [];
            this._busy = false;
        }
        this.sendJSON({type: 'resume-transfer-response', transferId: message.transferId,
            accepted, offset, completedCount, paused: !!this._pauseRequested});
    }

    _onResumeTransferResponse(message) {
        if (!this._resumeAwaiting || message.transferId !== this._transferId) return;
        clearTimeout(this._resumeTimer);
        this._resumeTimer = null;
        this._resumeAwaiting = false;
        this._resumeStateRole = null;
        this._pauseRequested = this._pauseRequested || !!message.paused;
        const currentFile = this._currentFile;
        if (message.accepted
            && Number.isInteger(message.completedCount)
            && message.completedCount === this._fileIndex) {
            this._onFileTransferCompleted();
            return;
        }
        if (message.accepted
            && currentFile
            && message.completedCount === this._fileIndex - 1
            && Number.isInteger(message.offset)
            && message.offset >= 0
            && (message.offset < currentFile.size || currentFile.size === 0)) {
            this._sendFile(currentFile, message.offset, true);
            return;
        }
        const files = this._transferFiles || [...(currentFile ? [currentFile] : []), ...this._filesQueue];
        this._currentFile = null;
        this._chunker = null;
        this._filesQueue = [];
        this._busy = false;
        if (!files.length) return;
        this.requestFileTransfer(files, undefined, this._pauseRequested).catch(error => {
            console.error('Could not restart interrupted file transfer:', error);
            Events.fire('notify-user', Localization.getTranslation('notifications.retry-transfer-error'));
        });
    }

    hasResumeState() {
        return !!this._resumeStateRole;
    }

    resumeTransfer() {
        if (this._resumeStateRole !== 'sender' || !this._currentFile) return false;
        this._resumeAwaiting = true;
        this.sendJSON({type: 'resume-transfer', transferId: this._transferId,
            name: this._currentFile.name, size: this._currentFile.size, paused: !!this._pauseRequested});
        this._resumeTimer = setTimeout(() => {
            if (this._resumeAwaiting) {
                this._onResumeTransferResponse({type: 'resume-transfer-response',
                    transferId: this._transferId, accepted: false});
            }
        }, 5000);
        return true;
    }

    _getResumeState() {
        if (this._currentFile && this._transferId) {
            return {
                role: 'sender',
                transferId: this._transferId,
                currentFile: this._currentFile,
                filesQueue: [...this._filesQueue],
                transferFiles: [...(this._transferFiles || [])],
                fileIndex: this._fileIndex,
                fileCount: this._fileCount,
                paused: !!this._pauseRequested
            };
        }
        if (this._requestAccepted?.transferId) {
            return {
                role: 'receiver',
                requestAccepted: this._requestAccepted,
                digester: this._digester,
                totalBytesReceived: this._totalBytesReceived,
                receivedFileCount: this._receivedFileCount,
                filesReceived: [...this._filesReceived],
                lastCompletedTransferId: this._lastCompletedTransferId,
                lastCompletedFileCount: this._lastCompletedFileCount,
                paused: !!this._pauseRequested
            };
        }
        if (this._lastCompletedTransferId) {
            return {
                role: 'receiver-completed',
                transferId: this._lastCompletedTransferId,
                completedFileCount: this._lastCompletedFileCount,
                paused: !!this._pauseRequested
            };
        }
        return null;
    }

    _restoreResumeState(state) {
        this._resumeStateRole = state.role;
        this._busy = state.role === 'sender' || state.role === 'receiver';
        if (state.role === 'sender') {
            this._transferId = state.transferId;
            this._currentFile = state.currentFile;
            this._filesQueue = [...state.filesQueue];
            this._transferFiles = [...state.transferFiles];
            this._fileIndex = state.fileIndex;
            this._fileCount = state.fileCount;
            this._pauseRequested = state.paused;
        } else if (state.role === 'receiver') {
            this._requestAccepted = state.requestAccepted;
            this._digester = state.digester;
            this._totalBytesReceived = state.totalBytesReceived;
            this._receivedFileCount = state.receivedFileCount;
            this._filesReceived = [...state.filesReceived];
            this._lastCompletedTransferId = state.lastCompletedTransferId;
            this._lastCompletedFileCount = state.lastCompletedFileCount;
            this._pauseRequested = state.paused;
            if (this._digester) this._digester._callback = fileBlob => this._onFileReceived(fileBlob);
        } else if (state.role === 'receiver-completed') {
            this._lastCompletedTransferId = state.transferId;
            this._lastCompletedFileCount = state.completedFileCount;
            this._pauseRequested = state.paused;
        }
    }

    _abortTransfer() {
        Events.fire('set-progress', {peerId: this._peerId, progress: 1, status: 'wait'});
        Events.fire('notify-user', Localization.getTranslation("notifications.files-incorrect"));
        this._filesReceived = [];
        this._requestAccepted = null;
        this._digester = null;
        this._lastCompletedTransferId = null;
        this._lastCompletedFileCount = 0;
        this._transferId = null;
        throw new Error("Received files differ from requested files. Abort!");
    }

    _onChunkReceived(chunk) {
        if(!this._digester || (!(chunk.byteLength || chunk.size) && this._digester._size !== 0)) return;

        const digester = this._digester;
        digester.unchunk(chunk);
        const progress = digester.progress;

        if (progress > 1) {
            this._abortTransfer();
        }
        if (progress === 1) return;

        this._onDownloadProgress(progress);

        // occasionally notify sender about our progress
        if (progress - this._lastProgress < 0.005 && progress !== 1) return;
        this._lastProgress = progress;
        this._sendProgress(progress);
    }

    _onDownloadProgress(progress) {
        if (!this._currentFile && !this._digester && !this._requestAccepted) return;
        this._transferProgress = progress;
        const file = this._currentFile
            ? {name: this._currentFile.name, index: this._fileIndex, count: this._fileCount}
            : this._digester && this._requestAccepted
                ? {name: this._digester._name, index: this._receivedFileCount - this._requestAccepted.header.length + 1,
                    count: this._receivedFileCount}
                : null;
        Events.fire('set-progress', {peerId: this._peerId, progress, status: 'transfer', file,
            transferId: this._activeTransferId()});
    }

    _activeTransferId() {
        return this._transferId || this._requestAccepted?.transferId;
    }

    requestTransferControl(action, transferId) {
        if (!['pause', 'resume', 'cancel'].includes(action) || transferId !== this._activeTransferId()) return false;
        this.sendJSON({type: 'transfer-control', action, transferId});
        this._applyTransferControl(action);
        return true;
    }

    _onTransferControl(message) {
        if (message.transferId !== this._activeTransferId()) return;
        this._applyTransferControl(message.action);
    }

    _applyTransferControl(action) {
        if (action === 'pause') {
            this._pauseRequested = true;
            this._emitTransferStatus('paused');
        } else if (action === 'resume') {
            this._pauseRequested = false;
            if (this._currentFile && !this._awaitingPartitionAck) this._sendNextPartition();
            else if (!this._currentFile && this._filesQueue?.length) this._dequeueFile();
            this._emitTransferStatus('transfer');
        } else if (action === 'cancel') {
            this._cancelActiveTransfer();
        }
    }

    _emitTransferStatus(status) {
        const file = this._currentFile
            ? {name: this._currentFile.name, index: this._fileIndex, count: this._fileCount}
            : this._requestAccepted?.header[0]
                ? {name: this._requestAccepted.header[0].name,
                    index: this._receivedFileCount - this._requestAccepted.header.length + 1,
                    count: this._receivedFileCount}
                : this._filesQueue?.[0]
                    ? {name: this._filesQueue[0].name, index: this._fileIndex + 1, count: this._fileCount}
                    : null;
        Events.fire('set-progress', {peerId: this._peerId, progress: this._transferProgress || 0,
            status, file, transferId: this._activeTransferId()});
    }

    _cancelActiveTransfer() {
        if (this._resumeTimer) clearTimeout(this._resumeTimer);
        this._resumeTimer = null;
        this._resumeAwaiting = false;
        this._resumeStateRole = null;
        if (this._chunker) this._chunker.cancel();
        this._chunker = null;
        this._currentFile = null;
        this._filesQueue = [];
        this._filesRequested = null;
        this._transferFiles = null;
        this._pendingTransferId = null;
        this._pauseRequested = false;
        this._transferId = null;
        this._requestPending = null;
        this._requestAccepted = null;
        this._digester = null;
        this._filesReceived = [];
        this._lastCompletedTransferId = null;
        this._lastCompletedFileCount = 0;
        this._busy = false;
        this._pauseRequested = false;
        this._awaitingPartitionAck = false;
        this._transferProgress = 0;
        Events.fire('set-progress', {peerId: this._peerId, progress: 1, status: 'wait'});
        Events.fire('notify-user', Localization.getTranslation('notifications.transfer-cancelled'));
    }

    async _onFileReceived(fileBlob) {
        const transferId = this._requestAccepted.transferId;
        const acceptedHeader = this._requestAccepted.header.shift();
        this._totalBytesReceived += fileBlob.size;

        const sameSize = fileBlob.size === acceptedHeader.size;
        const sameName = fileBlob.name === acceptedHeader.name
        if (!sameSize || !sameName) {
            this._abortTransfer();
        }
        this._digester = null;
        this._lastCompletedTransferId = transferId;
        this._lastCompletedFileCount = this._receivedFileCount - this._requestAccepted.header.length;
        this._sendProgress(1);
        this.sendJSON({type: 'file-transfer-complete'});
        Events.fire('file-transfer-recorded', {peerId: this._peerId, name: fileBlob.name, direction: 'received'});

        // include for compatibility with 'Snapdrop & PairDrop for Android' app
        Events.fire('file-received', fileBlob);

        this._filesReceived.push(fileBlob);
        if (!this._requestAccepted.header.length) {
            this._busy = false;
            Events.fire('set-progress', {peerId: this._peerId, progress: 0, status: 'process'});
            Events.fire('files-received', {peerId: this._peerId, files: this._filesReceived, imagesOnly: this._requestAccepted.imagesOnly, totalSize: this._requestAccepted.totalSize});
            this._filesReceived = [];
            this._requestAccepted = null;
        }
    }

    _onFileTransferCompleted() {
        if (!this._currentFile) return;
        Events.fire('file-transfer-recorded', {peerId: this._peerId, name: this._currentFile.name, direction: 'sent'});
        this._currentFile = null;
        this._chunker = null;
        this._awaitingPartitionAck = false;
        if (!this._filesQueue.length) {
            this._busy = false;
            this._transferId = null;
            this._transferFiles = null;
            this._pauseRequested = false;
            Events.fire('set-progress', {peerId: this._peerId, progress: 1, status: 'wait'});
            Events.fire('notify-user', Localization.getTranslation("notifications.file-transfer-completed"));
            Events.fire('files-sent'); // used by 'Snapdrop & PairDrop for Android' app
        }
        else if (this._pauseRequested) {
            this._transferProgress = 0;
            this._emitTransferStatus('paused');
        }
        else {
            this._dequeueFile();
        }
    }

    _onFileTransferRequestResponded(message) {
        if (!message.accepted) {
            Events.fire('set-progress', {peerId: this._peerId, progress: 1, status: 'wait'});
            this._filesRequested = null;
            this._transferFiles = null;
            this._pendingTransferId = null;
            if (message.reason === 'ios-memory-limit') {
                Events.fire('notify-user', Localization.getTranslation("notifications.ios-memory-limit"));
            }
            return;
        }
        Events.fire('file-transfer-accepted');
        Events.fire('set-progress', {peerId: this._peerId, progress: 0, status: 'transfer',
            transferId: this._pendingTransferId});
        this.sendFiles();
    }

    _onMessageTransferCompleted() {
        Events.fire('notify-user', Localization.getTranslation("notifications.message-transfer-completed"));
    }

    sendText(text) {
        const unescaped = btoa(unescape(encodeURIComponent(text)));
        this.sendJSON({ type: 'text', text: unescaped });
    }

    _onTextReceived(message) {
        if (!message.text) return;
        const escaped = decodeURIComponent(escape(atob(message.text)));
        Events.fire('text-received', { text: escaped, peerId: this._peerId });
        this.sendJSON({ type: 'message-transfer-complete' });
    }

    _onDisplayNameChanged(message) {
        const displayNameHasChanged = this._displayName !== message.displayName

        if (message.displayName && displayNameHasChanged) {
            this._displayName = message.displayName;
        }

        Events.fire('peer-display-name-changed', {peerId: this._peerId, displayName: message.displayName});

        if (!displayNameHasChanged) return;
        Events.fire('notify-peer-display-name-changed', this._peerId);
    }
}

class RTCPeer extends Peer {

    constructor(serverConnection, isCaller, peerId, roomType, roomId, rtcConfig) {
        super(serverConnection, isCaller, peerId, roomType, roomId);

        this.rtcSupported = true;
        this.rtcConfig = rtcConfig

        if (!this._isCaller) return; // we will listen for a caller
        this._connect();
    }

    _connect() {
        if (!this._conn || this._conn.signalingState === "closed") this._openConnection();

        if (this._isCaller) {
            this._openChannel();
        }
        else {
            this._conn.ondatachannel = e => this._onChannelOpened(e);
        }
    }

    _openConnection() {
        this._conn = new RTCPeerConnection(this.rtcConfig);
        this._conn.onicecandidate = e => this._onIceCandidate(e);
        this._conn.onicecandidateerror = e => this._onError(e);
        this._conn.onconnectionstatechange = _ => this._onConnectionStateChange();
        this._conn.oniceconnectionstatechange = e => this._onIceConnectionStateChange(e);
    }

    _openChannel() {
        if (!this._conn) return;

        const channel = this._conn.createDataChannel('data-channel', {
            ordered: true,
            reliable: true // Obsolete. See https://developer.mozilla.org/en-US/docs/Web/API/RTCDataChannel/reliable
        });
        channel.onopen = e => this._onChannelOpened(e);
        channel.onerror = e => this._onError(e);

        this._conn
            .createOffer()
            .then(d => this._onDescription(d))
            .catch(e => this._onError(e));
    }

    _onDescription(description) {
        // description.sdp = description.sdp.replace('b=AS:30', 'b=AS:1638400');
        this._conn
            .setLocalDescription(description)
            .then(_ => this._sendSignal({ sdp: description }))
            .catch(e => this._onError(e));
    }

    _onIceCandidate(event) {
        if (!event.candidate) return;
        this._sendSignal({ ice: event.candidate });
    }

    onServerMessage(message) {
        if (!this._conn) this._connect();

        if (message.sdp) {
            this._conn
                .setRemoteDescription(message.sdp)
                .then(_ => {
                    if (message.sdp.type === 'offer') {
                        return this._conn
                            .createAnswer()
                            .then(d => this._onDescription(d));
                    }
                })
                .catch(e => this._onError(e));
        }
        else if (message.ice) {
            this._conn
                .addIceCandidate(new RTCIceCandidate(message.ice))
                .catch(e => this._onError(e));
        }
    }

    async _onChannelOpened(event) {
        console.log('RTC: channel opened with', this._peerId);
        const channel = event.channel || event.target;
        channel.binaryType = 'arraybuffer';
        channel.onmessage = e => this._onMessage(e.data);
        channel.onclose = _ => this._onChannelClosed();
        this._channel = channel;
        Events.on('beforeunload', e => this._onBeforeUnload(e));
        Events.on('pagehide', _ => this._onPageHide());
        try {
            const connectionHash = await this.getConnectionHash();
            Events.fire('peer-connected', {peerId: this._peerId, connectionHash});
        } catch (error) {
            this._onError(error);
            Events.fire('peer-connected', {peerId: this._peerId, connectionHash: ''});
        }
    }

    _onMessage(message) {
        if (typeof message === 'string') {
            console.log('RTC:', JSON.parse(message));
        }
        super._onMessage(message);
    }

    async getConnectionHash() {
        const localDescriptionLines = this._conn.localDescription.sdp.split("\r\n");
        const remoteDescriptionLines = this._conn.remoteDescription.sdp.split("\r\n");
        let localConnectionFingerprint, remoteConnectionFingerprint;
        for (let i=0; i<localDescriptionLines.length; i++) {
            if (localDescriptionLines[i].startsWith("a=fingerprint:")) {
                localConnectionFingerprint = localDescriptionLines[i].substring(14);
                break;
            }
        }
        for (let i=0; i<remoteDescriptionLines.length; i++) {
            if (remoteDescriptionLines[i].startsWith("a=fingerprint:")) {
                remoteConnectionFingerprint = remoteDescriptionLines[i].substring(14);
                break;
            }
        }
        if (!localConnectionFingerprint || !remoteConnectionFingerprint || !crypto.subtle) return '';
        const combinedFingerprints = this._isCaller
            ? localConnectionFingerprint + remoteConnectionFingerprint
            : remoteConnectionFingerprint + localConnectionFingerprint;
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(combinedFingerprints));
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    }

    _onBeforeUnload(e) {
        if (this._busy) {
            e.preventDefault();
            return Localization.getTranslation("notifications.unfinished-transfers-warning");
        }
    }

    _onPageHide() {
        this._disconnect();
    }

    _disconnect() {
        if (this._conn && this._channel) {
            this._channel.onclose = null;
            this._channel.close();
        }
        Events.fire('peer-disconnected', this._peerId);
    }

    _onChannelClosed() {
        console.log('RTC: channel closed', this._peerId);
        Events.fire('rtc-connection-failed', this._peerId);
    }

    _onConnectionStateChange() {
        console.log('RTC: state changed:', this._conn.connectionState);
        switch (this._conn.connectionState) {
            case 'disconnected':
                Events.fire('rtc-connection-failed', this._peerId);
                this._onError('rtc connection disconnected');
                break;
            case 'failed':
                Events.fire('rtc-connection-failed', this._peerId);
                this._onError('rtc connection failed');
                break;
        }
    }

    _onIceConnectionStateChange() {
        switch (this._conn.iceConnectionState) {
            case 'failed':
                this._onError('ICE Gathering failed');
                break;
            default:
                console.log('ICE Gathering', this._conn.iceConnectionState);
        }
    }

    _onError(error) {
        console.error(error);
    }

    _send(message) {
        if (!this._channel) this.refresh();
        this._channel.send(message);
    }

    _sendSignal(signal) {
        signal.type = 'signal';
        signal.to = this._peerId;
        signal.roomType = this._getRoomTypes()[0];
        signal.roomId = this._roomIds[this._getRoomTypes()[0]];
        this._server.send(signal);
    }

    refresh() {
        // check if channel is open. otherwise create one
        if (this._isConnected() || this._isConnecting()) return;

        // only reconnect if peer is caller
        if (!this._isCaller) return;

        this._connect();
    }

    _isConnected() {
        return this._channel && this._channel.readyState === 'open';
    }

    _isConnecting() {
        return this._channel && this._channel.readyState === 'connecting';
    }

    sendDisplayName(displayName) {
        if (!this._isConnected()) return;
        super.sendDisplayName(displayName);
    }
}

class WSPeer extends Peer {

    constructor(serverConnection, isCaller, peerId, roomType, roomId) {
        super(serverConnection, isCaller, peerId, roomType, roomId);

        this.rtcSupported = false;

        if (!this._isCaller) return; // we will listen for a caller
        this._sendSignal();
    }

    _send(chunk) {
        this.sendJSON({
            type: 'ws-chunk',
            chunk: arrayBufferToBase64(chunk)
        });
    }

    sendJSON(message) {
        message.to = this._peerId;
        message.roomType = this._getRoomTypes()[0];
        message.roomId = this._roomIds[this._getRoomTypes()[0]];
        this._server.send(message);
    }

    _sendSignal(connected = false) {
        this.sendJSON({type: 'signal', connected: connected});
    }

    onServerMessage(message) {
        this._peerId = message.sender.id;
        Events.fire('peer-connected', {peerId: message.sender.id, connectionHash: this.getConnectionHash()})
        if (message.connected) return;
        this._sendSignal(true);
    }

    getConnectionHash() {
        // Todo: implement SubtleCrypto asymmetric encryption and create connectionHash from public keys
        return "";
    }
}

class PeersManager {

    constructor(serverConnection) {
        this.peers = {};
        this._server = serverConnection;
        this._connectedPeerIds = new Set();
        this._retryTransfers = new Map();
        this._resumeTransfers = new Map();
        Events.on('room-active', e => {
            this._roomId = e.detail;
            this._server.activeRoomId = e.detail;
        });
        Events.on('signal', e => this._onMessage(e.detail));
        Events.on('peers', e => this._onPeers(e.detail));
        Events.on('files-selected', e => this._onFilesSelected(e.detail));
        Events.on('respond-to-files-transfer-request', e => this._onRespondToFileTransferRequest(e.detail))
        Events.on('send-text', e => this._onSendText(e.detail));
        Events.on('send-clipboard-to-peer', e => this._onSendClipboardToPeer(e.detail));
        Events.on('transfer-control-to-peer', e => this._onTransferControlToPeer(e.detail));
        Events.on('retry-transfer-to-peer', e => this._onRetryTransfer(e.detail.peerId));
        Events.on('peer-left', e => this._onPeerLeft(e.detail));
        Events.on('peer-joined', e => this._onPeerJoined(e.detail));
        Events.on('peer-connected', e => this._onPeerConnected(e.detail.peerId));
        Events.on('peer-disconnected', e => this._onPeerDisconnected(e.detail));
        Events.on('rtc-connection-failed', e => this._onRtcConnectionFailed(e.detail));

        // this device closes connection
        Events.on('room-secrets-deleted', e => this._onRoomSecretsDeleted(e.detail));
        Events.on('leave-public-room', e => this._onLeavePublicRoom(e.detail));

        // peer closes connection
        Events.on('secret-room-deleted', e => this._onSecretRoomDeleted(e.detail));

        Events.on('room-secret-regenerated', e => this._onRoomSecretRegenerated(e.detail));
        Events.on('display-name', e => this._onDisplayName(e.detail.displayName));
        Events.on('self-display-name-changed', e => this._notifyPeersDisplayNameChanged(e.detail));
        Events.on('notify-peer-display-name-changed', e => this._notifyPeerDisplayNameChanged(e.detail));
        Events.on('auto-accept-updated', e => this._onAutoAcceptUpdated(e.detail.roomSecret, e.detail.autoAccept));
        Events.on('ws-disconnected', _ => this._onWsDisconnected());
        Events.on('ws-relay', e => this._onWsRelay(e.detail));
        Events.on('ws-config', e => this._onWsConfig(e.detail));
    }

    _onWsConfig(wsConfig) {
        this._wsConfig = wsConfig;
    }

    _onMessage(message) {
        const peerId = message.sender.id;
        if (message.wsFallback && this._wsConfig && this._wsConfig.wsFallback) {
            const wasRtcPeer = this.peers[peerId] && this.peers[peerId].rtcSupported;
            const peer = this._switchToWsPeer(peerId);
            if (wasRtcPeer) {
                Events.fire('notify-user', Localization.getTranslation("notifications.connection-relayed"));
            }
            if (peer && !peer._isCaller) peer.onServerMessage(message);
            return;
        }
        if (this.peers[peerId]) this.peers[peerId].onServerMessage(message);
    }

    _onRtcConnectionFailed(peerId) {
        const peer = this.peers[peerId];
        if (!peer || !peer.rtcSupported) return;

        if (!this._wsConfig || !this._wsConfig.wsFallback) {
            Events.fire('notify-user', Localization.getTranslation("notifications.connection-failed"));
            Events.fire('peer-disconnected', peerId);
            return;
        }

        Events.fire('notify-user', Localization.getTranslation("notifications.connection-relayed"));
        peer._sendSignal({wsFallback: true});
        this._switchToWsPeer(peerId);
    }

    _switchToWsPeer(peerId) {
        const rtcPeer = this.peers[peerId];
        if (!rtcPeer || !rtcPeer.rtcSupported) return rtcPeer;
        this._rememberRetryFiles(peerId, this._unfinishedFiles(rtcPeer));
        const resumeState = rtcPeer._getResumeState();
        if (rtcPeer._resumeTimer) clearTimeout(rtcPeer._resumeTimer);
        rtcPeer._resumeAwaiting = false;

        const roomTypes = rtcPeer._getRoomTypes();
        const wsPeer = new WSPeer(
            this._server,
            rtcPeer._isCaller,
            peerId,
            roomTypes[0],
            rtcPeer._roomIds[roomTypes[0]]
        );
        wsPeer._roomIds = {...rtcPeer._roomIds};
        if (resumeState) wsPeer._restoreResumeState(resumeState);
        this.peers[peerId] = wsPeer;

        if (rtcPeer._channel) rtcPeer._channel.onclose = null;
        if (rtcPeer._conn) rtcPeer._conn.close();

        return wsPeer;
    }

    _refreshPeer(peerId, roomType, roomId) {
        if (!this._peerExists(peerId)) return false;

        const peer = this.peers[peerId];
        const roomTypesDiffer = Object.keys(peer._roomIds)[0] !== roomType;
        const roomIdsDiffer = peer._roomIds[roomType] !== roomId;

        // if roomType or roomId for roomType differs peer is already connected
        // -> only update roomSecret and reevaluate auto accept
        if (roomTypesDiffer || roomIdsDiffer) {
            peer._updateRoomIds(roomType, roomId);
            peer._evaluateAutoAccept();

            return true;
        }

        peer.refresh();

        return true;
    }

    _createOrRefreshPeer(isCaller, peerId, roomType, roomId, rtcSupported) {
        if (roomType !== 'public-id') return;
        if (this._peerExists(peerId)) {
            this._refreshPeer(peerId, roomType, roomId);
            return;
        }

        if (window.isRtcSupported && rtcSupported) {
            this.peers[peerId] = new RTCPeer(this._server, isCaller, peerId, roomType, roomId, this._wsConfig.rtcConfig);
        }
        else if (this._wsConfig.wsFallback) {
            this.peers[peerId] = new WSPeer(this._server, isCaller, peerId, roomType, roomId);
        }
        else {
            console.warn("Websocket fallback is not activated on this instance.\n" +
                "Activate WebRTC in this browser or ask the admin of this instance to activate the websocket fallback.")
        }
        if (this.peers[peerId]) this._restoreResumeState(peerId, this.peers[peerId]);
    }

    _onPeerJoined(message) {
        this._createOrRefreshPeer(false, message.peer.id, message.roomType, message.roomId, message.peer.rtcSupported);
    }

    _onPeers(message) {
        message.peers.forEach(peer => {
            this._createOrRefreshPeer(true, peer.id, message.roomType, message.roomId, peer.rtcSupported);
        })
    }

    _onWsRelay(message) {
        if (!this._wsConfig.wsFallback) return;

        const messageJSON = JSON.parse(message);
        if (!this.peers[messageJSON.sender.id]) return;
        if (messageJSON.type === 'ws-chunk') message = base64ToArrayBuffer(messageJSON.chunk);
        this.peers[messageJSON.sender.id]._onMessage(message);
    }

    _onRespondToFileTransferRequest(detail) {
        this.peers[detail.to]._respondToFileTransferRequest(detail.accepted);
    }

    async _onFilesSelected(message) {
        const recipients = this._roomRecipients();
        if (!recipients.length) return;
        let files = mime.addMissingMimeTypesToFiles([...message.files]);
        await Promise.all(recipients.map(peer => peer.requestFileTransfer(files)));
    }

    _onSendText(message) {
        this._roomRecipients().forEach(peer => peer.sendText(message.text));
    }

    _onSendClipboardToPeer({roomSecret, text}) {
        const peerId = this._getPeerIdsFromRoomId(roomSecret)
            .find(id => this._connectedPeerIds.has(id));
        const peer = this.peers[peerId];
        if (!peer || !peer._isPaired() || !this._connectedPeerIds.has(peerId)) {
            Events.fire('notify-user', Localization.getTranslation('notifications.clipboard-peer-unavailable'));
            return;
        }
        peer.sendText(text);
    }

    _onTransferControlToPeer({peerId, action, transferId}) {
        const peer = this.peers[peerId];
        if (!peer || !this._connectedPeerIds.has(peerId)
            || !peer.requestTransferControl(action, transferId)) {
            Events.fire('notify-user', Localization.getTranslation('notifications.transfer-control-unavailable'));
        }
    }

    _rememberRetryFiles(peerId, files) {
        if (!files.length) return;
        const previous = this._retryTransfers.get(peerId);
        if (previous) clearTimeout(previous.timer);
        const transfer = {
            files: [...new Set([...(previous?.files || []), ...files])],
            timer: setTimeout(() => {
                if (this._retryTransfers.get(peerId) !== transfer) return;
                this._retryTransfers.delete(peerId);
                Events.fire('transfer-retry-expired', {peerId});
            }, 10 * 60 * 1000)
        };
        this._retryTransfers.set(peerId, transfer);
    }

    _rememberResumeState(peerId, state) {
        if (!state) return;
        const previous = this._resumeTransfers.get(peerId);
        if (previous) clearTimeout(previous.timer);
        const entry = {
            state,
            timer: setTimeout(() => {
                if (this._resumeTransfers.get(peerId) === entry) this._resumeTransfers.delete(peerId);
            }, 10 * 60 * 1000)
        };
        this._resumeTransfers.set(peerId, entry);
    }

    _restoreResumeState(peerId, peer) {
        const entry = this._resumeTransfers.get(peerId);
        if (!entry) return;
        clearTimeout(entry.timer);
        this._resumeTransfers.delete(peerId);
        peer._restoreResumeState(entry.state);
    }

    _unfinishedFiles(peer) {
        return [
            ...(peer._currentFile ? [peer._currentFile] : peer._filesRequested || []),
            ...(peer._filesQueue || [])
        ];
    }

    async _onRetryTransfer(peerId) {
        const transfer = this._retryTransfers.get(peerId);
        const peer = this.peers[peerId];
        if (!transfer || !peer || !this._connectedPeerIds.has(peerId)) {
            Events.fire('notify-user', Localization.getTranslation('notifications.retry-transfer-unavailable'));
            return;
        }
        clearTimeout(transfer.timer);
        this._retryTransfers.delete(peerId);
        Events.fire('transfer-retry-started', {peerId});
        try {
            await peer.requestFileTransfer(transfer.files);
        } catch (error) {
            console.error('Could not retry interrupted file transfer:', error);
            this._rememberRetryFiles(peerId, transfer.files);
            Events.fire('transfer-retry-available', {peerId, count: transfer.files.length});
            Events.fire('notify-user', Localization.getTranslation('notifications.retry-transfer-error'));
        }
    }

    _roomRecipients() {
        if (!this._roomId) {
            Events.fire('notify-user', Localization.getTranslation('notifications.join-room-first'));
            return [];
        }
        const recipients = Object.values(this.peers).filter(peer =>
            peer._roomIds['public-id'] === this._roomId && this._connectedPeerIds.has(peer._peerId)
        );
        if (!recipients.length) {
            Events.fire('notify-user', Localization.getTranslation('notifications.no-room-members'));
        }
        return recipients;
    }

    _onPeerLeft(message) {
        if (this._peerExists(message.peerId) && this._webRtcSupported(message.peerId)) {
            console.log('WSPeer left:', message.peerId);
        }
        if (message.disconnect === true) {
            // if user actively disconnected from PairDrop server, disconnect all peer to peer connections immediately
            this._disconnectOrRemoveRoomTypeByPeerId(message.peerId, message.roomType);

            // If no peers are connected anymore, we can safely assume that no other tab on the same browser is connected:
            // Tidy up peerIds in localStorage
            if (Object.keys(this.peers).length === 0) {
                BrowserTabsConnector
                    .removeOtherPeerIdsFromLocalStorage()
                    .then(peerIds => {
                        if (!peerIds) return;
                        console.log("successfully removed other peerIds from localStorage");
                    });
            }
        }
    }

    _onPeerConnected(peerId) {
        this._connectedPeerIds.add(peerId);
        this._notifyPeerDisplayNameChanged(peerId);
        const peer = this.peers[peerId];
        if (peer?.hasResumeState()) {
            const retry = this._retryTransfers.get(peerId);
            if (retry) clearTimeout(retry.timer);
            this._retryTransfers.delete(peerId);
            Events.fire('transfer-retry-started', {peerId});
            peer.resumeTransfer();
            return;
        }
        const transfer = this._retryTransfers.get(peerId);
        if (transfer) {
            Events.fire('transfer-retry-available', {peerId, count: transfer.files.length});
        }
    }

    _peerExists(peerId) {
        return !!this.peers[peerId];
    }

    _webRtcSupported(peerId) {
        return this.peers[peerId].rtcSupported
    }

    _onWsDisconnected() {
        if (!this._wsConfig || !this._wsConfig.wsFallback) return;

        for (const peerId in this.peers) {
            if (!this._webRtcSupported(peerId)) {
                Events.fire('peer-disconnected', peerId);
            }
        }
    }

    _onPeerDisconnected(peerId) {
        this._connectedPeerIds.delete(peerId);
        const peer = this.peers[peerId];
        if (peer) {
            this._rememberRetryFiles(peerId, this._unfinishedFiles(peer));
            this._rememberResumeState(peerId, peer._getResumeState());
            if (peer._resumeTimer) clearTimeout(peer._resumeTimer);
            peer._resumeAwaiting = false;
        }
        delete this.peers[peerId];
        if (!peer || !peer._conn) return;
        if (peer._channel) peer._channel.onclose = null;
        peer._conn.close();
        peer._busy = false;
        peer._roomIds = {};
    }

    _onRoomSecretsDeleted(roomSecrets) {
        for (let i=0; i<roomSecrets.length; i++) {
            this._disconnectOrRemoveRoomTypeByRoomId('secret', roomSecrets[i]);
        }
    }

    _onLeavePublicRoom(publicRoomId) {
        this._disconnectOrRemoveRoomTypeByRoomId('public-id', publicRoomId);
    }

    _onSecretRoomDeleted(roomSecret) {
        this._disconnectOrRemoveRoomTypeByRoomId('secret', roomSecret);
    }

    _disconnectOrRemoveRoomTypeByRoomId(roomType, roomId) {
        const peerIds = this._getPeerIdsFromRoomId(roomId);

        if (!peerIds.length) return;

        for (let i=0; i<peerIds.length; i++) {
            this._disconnectOrRemoveRoomTypeByPeerId(peerIds[i], roomType);
        }
    }

    _disconnectOrRemoveRoomTypeByPeerId(peerId, roomType) {
        const peer = this.peers[peerId];

        if (!peer) return;

        if (peer._getRoomTypes().length > 1) {
            peer._removeRoomType(roomType);
        }
        else {
            Events.fire('peer-disconnected', peerId);
        }
    }

    _onRoomSecretRegenerated(message) {
        PersistentStorage
            .updateRoomSecret(message.oldRoomSecret, message.newRoomSecret)
            .then(_ => {
                console.log("successfully regenerated room secret");
                Events.fire("room-secrets", [message.newRoomSecret]);
            })
    }

    _notifyPeersDisplayNameChanged(newDisplayName) {
        this._displayName = newDisplayName ? newDisplayName : this._originalDisplayName;
        for (const peerId in this.peers) {
            this._notifyPeerDisplayNameChanged(peerId);
        }
    }

    _notifyPeerDisplayNameChanged(peerId) {
        const peer = this.peers[peerId];
        if (!peer) return;
        this.peers[peerId].sendDisplayName(this._displayName);
    }

    _onDisplayName(displayName) {
        this._originalDisplayName = displayName;
        // if the displayName has not been changed (yet) set the displayName to the original displayName
        if (!this._displayName) this._displayName = displayName;
    }

    _onAutoAcceptUpdated(roomSecret, autoAccept) {
        const peerId = this._getPeerIdsFromRoomId(roomSecret)[0];

        if (!peerId) return;

        this.peers[peerId]._setAutoAccept(autoAccept);
    }

    _getPeerIdsFromRoomId(roomId) {
        if (!roomId) return [];

        let peerIds = []
        for (const peerId in this.peers) {
            const peer = this.peers[peerId];

            // peer must have same roomId.
            if (Object.values(peer._roomIds).includes(roomId)) {
                peerIds.push(peer._peerId);
            }
        }
        return peerIds;
    }
}

class FileChunker {

    constructor(file, onChunk, onPartitionEnd, offset = 0) {
        this._chunkSize = 64000; // 64 KB
        this._maxPartitionSize = 1e6; // 1 MB
        this._offset = offset;
        this._partitionSize = 0;
        this._file = file;
        this._onChunk = onChunk;
        this._onPartitionEnd = onPartitionEnd;
        this._reader = new FileReader();
        this._reader.addEventListener('load', e => this._onChunkRead(e.target.result));
    }

    nextPartition() {
        this._partitionSize = 0;
        this._readChunk();
    }

    _readChunk() {
        if (this._cancelled) return;
        const chunk = this._file.slice(this._offset, this._offset + this._chunkSize);
        this._reader.readAsArrayBuffer(chunk);
    }

    _onChunkRead(chunk) {
        if (this._cancelled) return;
        this._offset += chunk.byteLength;
        this._partitionSize += chunk.byteLength;
        this._onChunk(chunk);
        if (this.isFileEnd()) return;
        if (this._isPartitionEnd()) {
            this._onPartitionEnd(this._offset);
            return;
        }
        this._readChunk();
    }

    repeatPartition() {
        this._offset -= this._partitionSize;
        this.nextPartition();
    }

    cancel() {
        this._cancelled = true;
        if (this._reader.readyState === 1) this._reader.abort();
    }

    _isPartitionEnd() {
        return this._partitionSize >= this._maxPartitionSize;
    }

    isFileEnd() {
        return this._offset >= this._file.size;
    }
}

class FileDigester {

    constructor(meta, totalSize, totalBytesReceived, callback) {
        this._buffer = [];
        this._bytesReceived = 0;
        this._size = meta.size;
        this._name = meta.name;
        this._mime = meta.mime;
        this._totalSize = totalSize;
        this._totalBytesReceived = totalBytesReceived;
        this._callback = callback;
    }

    unchunk(chunk) {
        this._buffer.push(chunk);
        this._bytesReceived += chunk.byteLength || chunk.size;
        this.progress = (this._totalBytesReceived + this._bytesReceived) / this._totalSize;
        if (isNaN(this.progress)) this.progress = 1

        if (this._bytesReceived < this._size) return;
        // we are done
        const blob = new Blob(this._buffer)
        this._buffer = null;
        this._callback(new File([blob], this._name, {
            type: this._mime || "application/octet-stream",
            lastModified: new Date().getTime()
        }));
    }
}
