'use strict';

const assert = require('node:assert');
const { EventEmitter } = require('node:events');

const { FakeNetwork, FakeGateway } = require('../lib/fakeNetwork');
const { Hub } = require('../../build/lib/Hub');

const KEY = '0987654321qwerty';
const WRONG_KEY = 'ytrewq1234567890';
const IP1 = '192.168.1.10';
const IP2 = '192.168.1.11';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check, text, timeout = 1500) {
    const until = Date.now() + timeout;
    while (!check()) {
        assert.ok(Date.now() < until, `Timeout: ${text}`);
        await delay(5);
    }
}

describe('Rejected write commands', () => {
    let network;
    let gateway;

    beforeEach(() => {
        network = new FakeNetwork();
        gateway = new FakeGateway(network, { ip: IP1, sid: 'f0b429000001', key: KEY });
    });
    afterEach(() => network.restore());

    describe('Hub', () => {
        let hub;
        let errors;
        let logs;
        let values;

        async function start(options = { key: KEY }) {
            hub = new Hub(options);
            errors = [];
            logs = { warning: [], debug: [] };
            values = [];
            hub.on('error', error => errors.push(error));
            hub.on('warning', text => logs.warning.push(text));
            hub.on('debug', text => logs.debug.push(text));
            hub.on('data', (sid, _type, data) => values.push({ sid, ...data }));
            hub.listen();
            await delay(5);
            gateway.heartbeat();
            gateway.report('plug', 'plug1', { status: 'off' });
            gateway.report('ctrl_neutral2', 'wall1', { channel_0: 'off' });
            gateway.report('relay.c2acn01', 'relay1', { channel_0: 'off' });
            gateway.report('curtain', 'curtain1', { curtain_level: '0' });
            // the gateway is asked for its devices when it is found
            await waitFor(() => gateway.tokenRequests === 1 && gateway.reads >= 1, 'device list');
            await delay(10);
            gateway.tokenRequests = 0;
            gateway.reads = 0;
        }

        afterEach(() => hub.stop());

        const accepted = () => gateway.writes.filter(write => write.accepted);

        it('sends an accepted command once', async () => {
            await start();
            hub.getSensor('plug1').Control('state', true);
            await delay(50);
            assert.deepStrictEqual(gateway.writes, [{ sid: 'plug1', values: { channel_0: 'on' }, accepted: true }]);
            assert.strictEqual(gateway.tokenRequests, 0);
            assert.deepStrictEqual(logs.warning, []);
        });

        for (const [name, sid, attr, value, expected] of [
            ['gateway', 'f0b429000001', 'on', false, { rgb: 0 }],
            ['plug', 'plug1', 'state', true, { channel_0: 'on' }],
            ['wall switch', 'wall1', 'channel_1', true, { channel_1: 'on' }],
            ['relay', 'relay1', 'channel_0', true, { channel_0: 'on' }],
            ['curtain', 'curtain1', 'curtain_level', 50, { curtain_level: '50' }],
        ]) {
            it(`repeats the command with a fresh token: ${name}`, async () => {
                await start();
                gateway.rotateToken();
                hub.getSensor(sid).Control(attr, value);
                await waitFor(() => accepted().length, 'accepted command');
                await delay(30);

                assert.deepStrictEqual(gateway.writes, [
                    { sid, values: expected, accepted: false },
                    { sid, values: expected, accepted: true },
                ]);
                assert.strictEqual(gateway.tokenRequests, 1);
                assert.strictEqual(gateway.reads, 0, 'the devices were read again');
                assert.deepStrictEqual(errors, []);
                assert.deepStrictEqual(logs.warning, []);
                assert.ok(logs.debug.some(text => text.includes('was outdated')));
            });
        }

        it('repeats the command with protocol 2', async () => {
            gateway.proto = '2.0.1';
            await start();
            gateway.rotateToken();
            hub.getSensor('plug1').Control('state', true);
            await waitFor(() => accepted().length, 'accepted command');
            assert.strictEqual(gateway.writes.length, 2);
            assert.deepStrictEqual(accepted()[0].values, { channel_0: 'on' });
        });

        it('uses the token of a heartbeat if the gateway does not answer the request', async () => {
            await start();
            gateway.answerTokenRequests = false;
            gateway.rotateToken();
            hub.getSensor('plug1').Control('state', true);
            await waitFor(() => gateway.tokenRequests, 'token request');
            gateway.heartbeat();
            await waitFor(() => accepted().length, 'accepted command');
            assert.strictEqual(gateway.writes.length, 2);
        });

        it('gives up if no token arrives', async function () {
            this.timeout(6000);
            await start();
            gateway.answerTokenRequests = false;
            gateway.rotateToken();
            hub.getSensor('plug1').Control('state', true);
            await waitFor(() => logs.warning.length, 'warning', 4000);
            gateway.heartbeat();
            await delay(50);
            assert.strictEqual(gateway.writes.length, 1);
            assert.match(logs.warning[0], /plug1 is lost: gateway 192\.168\.1\.10/);
            assert.deepStrictEqual(errors, []);
        });

        it('stops after three attempts if the key is wrong and names the gateway', async function () {
            this.timeout(6000);
            await start({ key: WRONG_KEY });
            hub.getSensor('plug1').Control('state', true);
            await waitFor(() => logs.warning.length, 'warning', 3000);
            await delay(1500);

            assert.strictEqual(gateway.writes.length, 3);
            assert.strictEqual(logs.warning.length, 1);
            assert.match(logs.warning[0], /Invalid key.*3 attempts.*192\.168\.1\.10/);
            assert.ok(!logs.warning[0].includes(WRONG_KEY) && !logs.warning[0].includes(gateway.token));
            assert.deepStrictEqual(errors, []);
        });

        it('does not send a command with an unusable key and does not report a connection error', async () => {
            await start({ key: 'short' });
            hub.getSensor('plug1').Control('state', true);
            await delay(30);
            assert.strictEqual(gateway.writes.length, 0);
            assert.strictEqual(logs.warning.length, 1);
            assert.deepStrictEqual(errors, []);
        });

        it('does not repeat a command after a newer one for the same value was accepted', async () => {
            await start();
            gateway.rotateToken();
            gateway.answerTokenRequests = false;
            hub.getSensor('plug1').Control('state', true);
            await waitFor(() => gateway.tokenRequests, 'token request');

            // the newer command is accepted before the rejected one gets its token
            hub.token[IP1] = gateway.token;
            hub.getSensor('plug1').Control('state', false);
            await waitFor(() => accepted().length, 'accepted command');
            gateway.heartbeat();
            await delay(50);

            assert.deepStrictEqual(
                gateway.writes.map(write => write.values.channel_0),
                ['on', 'off'],
            );
        });

        it('repeats only the newest of two rejected commands', async () => {
            await start();
            gateway.rotateToken();
            hub.getSensor('plug1').Control('state', true);
            hub.getSensor('plug1').Control('state', false);
            await waitFor(() => accepted().length, 'accepted command');
            await delay(50);
            assert.deepStrictEqual(
                gateway.writes.map(write => `${write.values.channel_0} ${write.accepted}`),
                ['on false', 'off false', 'off true'],
            );
        });

        it('repeats rejected commands for different channels', async () => {
            await start();
            gateway.rotateToken();
            hub.getSensor('wall1').Control('channel_0', true);
            hub.getSensor('wall1').Control('channel_1', true);
            await waitFor(() => accepted().length === 2, 'accepted commands');
            assert.deepStrictEqual(
                accepted().map(write => write.values),
                [{ channel_0: 'on' }, { channel_1: 'on' }],
            );
        });

        it('reports other errors of a command without repeating it', async () => {
            await start();
            gateway.send({ cmd: 'write_ack', model: 'plug', sid: 'plug1', data: '{"error":"No device"}' });
            await delay(20);
            assert.strictEqual(logs.warning.length, 1);
            assert.match(logs.warning[0], /192\.168\.1\.10.*plug1.*No device/);
            assert.strictEqual(gateway.tokenRequests, 0);
            assert.deepStrictEqual(errors, []);
        });

        it('sends nothing after the stop', async () => {
            await start();
            gateway.answerTokenRequests = false;
            gateway.rotateToken();
            hub.getSensor('plug1').Control('state', true);
            await waitFor(() => gateway.tokenRequests, 'token request');
            hub.stop();
            assert.strictEqual(hub.tokenRefreshes.size, 0);
            await delay(30);
            assert.strictEqual(gateway.writes.length, 1);
        });

        it('delivers the reports of all gateways while a command is repeated', async () => {
            const second = new FakeGateway(network, { ip: IP2, sid: '34ce00000001', key: KEY });
            await start();
            second.heartbeat();
            gateway.answerTokenRequests = false;
            gateway.rotateToken();
            hub.getSensor('plug1').Control('state', true);
            await waitFor(() => gateway.tokenRequests, 'token request');

            second.report('magnet', 'door2', { status: 'open' });
            gateway.report('magnet', 'door1', { status: 'open' });
            assert.ok(values.some(value => value.sid === 'door1' && value.state === true));
            assert.ok(values.some(value => value.sid === 'door2' && value.state === true));
            // the token of another gateway must not trigger the repetition
            second.heartbeat();
            await delay(20);
            assert.strictEqual(gateway.writes.length, 1);
        });
    });

    describe('Adapter', () => {
        const corePath = require.resolve('@iobroker/adapter-core');
        const mainPath = require.resolve('../../build/main');
        let originalCore;
        let adapter;

        /** Only what `main.ts` needs to run without js-controller */
        class FakeAdapter extends EventEmitter {
            constructor() {
                super();
                this.namespace = 'mihome.0';
                this.config = { port: 9898, bind: '0.0.0.0', key: KEY, heartbeatTimeout: 20000, restartInterval: 50 };
                this.states = {};
                this.logs = [];
                this.log = {};
                for (const level of ['debug', 'info', 'warn', 'error']) {
                    this.log[level] = text => this.logs.push({ level, text });
                }
            }
            setTimeout(cb, ms) {
                return setTimeout(cb, ms);
            }
            clearTimeout(timer) {
                clearTimeout(timer);
            }
            async getForeignObjectsAsync() {
                return {};
            }
            async getForeignObjectAsync() {
                return null;
            }
            async setForeignObjectAsync() {}
            async subscribeStates() {}
            async setState(id, val) {
                this.states[`${this.namespace}.${id}`] = val;
            }
            async setForeignState(id, val) {
                this.states[id] = val;
            }
            async setForeignStateAsync(id, val) {
                this.states[id] = val;
            }
        }

        beforeEach(async () => {
            // the real module terminates the process if no js-controller is installed
            originalCore = require.cache[corePath];
            require.cache[corePath] = { id: corePath, loaded: true, exports: { Adapter: FakeAdapter } };
            delete require.cache[mainPath];
            adapter = require(mainPath)();
            adapter.emit('ready');
            await waitFor(() => network.sockets.length === 1, 'socket');
            await delay(10);
            gateway.heartbeat();
            gateway.report('plug', 'plug1', { status: 'off' });
            await delay(20);
        });
        afterEach(async () => {
            await new Promise(resolve => adapter.emit('unload', resolve));
            if (originalCore) {
                require.cache[corePath] = originalCore;
            } else {
                delete require.cache[corePath];
            }
            delete require.cache[mainPath];
        });

        it('keeps the connection after a rejected command', async () => {
            gateway.rotateToken();
            adapter.emit('stateChange', 'mihome.0.devices.plug_plug1.state', { val: true, ack: false });
            await waitFor(() => gateway.writes.some(write => write.accepted), 'accepted command');
            gateway.report('plug', 'plug1', { status: 'on' });
            await delay(150);

            assert.strictEqual(network.sockets.length, 1, 'the socket was replaced');
            assert.strictEqual(network.socket.closed, false);
            assert.strictEqual(adapter.states['mihome.0.info.connection'], true);
            assert.strictEqual(adapter.states['mihome.0.devices.plug_plug1.state'], true);
            assert.deepStrictEqual(
                adapter.logs.filter(({ level }) => level === 'warn' || level === 'error'),
                [],
            );
        });

        it('still restarts after a socket error', async () => {
            network.socket.emit('error', new Error('socket failed'));
            assert.strictEqual(network.sockets[0].closed, true);
            assert.ok(adapter.logs.some(({ level, text }) => level === 'error' && text === 'socket failed'));
            await waitFor(() => network.sockets.length === 2, 'new socket');
            assert.strictEqual(network.socket.closed, false);
        });
    });
});
