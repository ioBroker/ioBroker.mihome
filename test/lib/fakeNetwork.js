'use strict';

const { createCipheriv } = require('node:crypto');
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');

const IV = Buffer.from('17996d093d28ddb3ba695a2e6f58562e', 'hex');

/** UDP socket of the adapter without a network: everything it sends is delivered to the fake gateways */
class FakeSocket extends EventEmitter {
    constructor(network) {
        super();
        this.network = network;
        this.closed = false;
    }

    bind(port) {
        this.port = port;
        setImmediate(() => !this.closed && this.emit('listening'));
    }

    address() {
        return { address: '0.0.0.0', port: this.port };
    }

    setBroadcast() {}
    setMulticastTTL() {}
    addMembership() {}

    send(json, _offset, _length, _port, address) {
        const msg = JSON.parse(json);
        setImmediate(() => this.network.gateways[address]?.onMessage(msg));
    }

    close(cb) {
        this.closed = true;
        cb?.();
    }
}

/** Replaces `dgram.createSocket`, so that several gateways can be simulated on every platform */
class FakeNetwork {
    constructor() {
        this.gateways = {};
        /** All sockets the adapter has opened */
        this.sockets = [];
        this.original = dgram.createSocket;
        dgram.createSocket = () => {
            const socket = new FakeSocket(this);
            this.sockets.push(socket);
            return socket;
        };
    }

    get socket() {
        return this.sockets[this.sockets.length - 1];
    }

    restore() {
        dgram.createSocket = this.original;
    }
}

/** Gateway that checks the key of the `write` commands like a real one */
class FakeGateway {
    constructor(network, { ip, sid, key, proto = '1.1.2' }) {
        Object.assign(this, { network, ip, sid, key, proto });
        this.token = 'token00000000000';
        this.counter = 0;
        /** All received `write` commands: { sid, values, accepted } */
        this.writes = [];
        /** Number of received token requests */
        this.tokenRequests = 0;
        /** Number of received `read` commands */
        this.reads = 0;
        this.answerTokenRequests = true;
        network.gateways[ip] = this;
    }

    get isV2() {
        return this.proto.startsWith('2');
    }

    /** The gateway uses a new token, but the heartbeat with it does not reach the adapter */
    rotateToken() {
        this.token = `token${String(++this.counter).padStart(11, '0')}`;
    }

    send(msg) {
        if (!this.network.socket.closed) {
            this.network.socket.emit('message', Buffer.from(JSON.stringify(msg)), { address: this.ip });
        }
    }

    values(data) {
        return this.isV2
            ? { params: Object.entries(data).map(([name, value]) => ({ [name]: value })) }
            : { data: JSON.stringify(data) };
    }

    heartbeat() {
        this.send({
            cmd: 'heartbeat',
            model: 'gateway',
            sid: this.sid,
            token: this.token,
            proto_version: this.proto,
            ...this.values({ ip: this.ip }),
        });
    }

    report(model, sid, data) {
        this.send({ cmd: 'report', model, sid, ...this.values(data) });
    }

    onMessage(msg) {
        if (msg.cmd === 'read') {
            this.reads++;
        } else if (msg.cmd === 'get_id_list' || msg.cmd === 'discovery') {
            this.tokenRequests++;
            if (this.answerTokenRequests) {
                const answer = this.isV2
                    ? { cmd: 'discovery_rsp', dev_list: [{ sid: 'plug1', model: 'plug' }] }
                    : { cmd: 'get_id_list_ack', data: '["plug1"]' };
                this.send({ ...answer, sid: this.sid, token: this.token });
            }
        } else if (msg.cmd === 'write') {
            const { key, ...values } = this.isV2 ? { ...Object.assign({}, ...msg.params), key: msg.key } : msg.data;
            const cipher = createCipheriv('aes-128-cbc', this.key, IV);
            const accepted = key === cipher.update(this.token, 'ascii', 'hex');
            this.writes.push({ sid: msg.sid, values, accepted });
            this.send({
                cmd: this.isV2 ? 'write_rsp' : 'write_ack',
                model: msg.model,
                sid: msg.sid,
                ...this.values(accepted ? values : { error: 'Invalid key' }),
            });
        }
    }
}

module.exports = { FakeNetwork, FakeGateway };
