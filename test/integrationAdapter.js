'use strict';

const path = require('node:path');
const assert = require('node:assert');
const { tests } = require('@iobroker/testing');

const GatewaySimulator = require('./lib/gateway');

/** Values that the devices of the gateway simulator must produce */
const expectedStates = {
    'mihome.0.devices.gateway_81726387164871.illumination': 1180,
    'mihome.0.devices.gateway_81726387164871.on': false,
    'mihome.0.devices.gateway_81726387164871.dimmer': 0,
    'mihome.0.devices.gateway_81726387164871.rgb': '#000000',
    'mihome.0.devices.86sw2_1234567abeefc.channel_1': false,
    'mihome.0.devices.86sw2_1234567abeefc.channel_1_double': false,
    'mihome.0.devices.86sw2_1234567abeefc.dual_channel': false,
    'mihome.0.devices.weather_v1_1652761251244.temperature': 20.3,
    'mihome.0.devices.weather_v1_1652761251244.humidity': 66.06,
    'mihome.0.devices.weather_v1_1652761251244.pressure': 1001.2,
    'mihome.0.devices.cube_287658275634875.voltage': 2.8,
    'mihome.0.devices.cube_287658275634875.percent': 42,
    'mihome.0.devices.cube_287658275634875.rotate': 6.5,
    'mihome.0.devices.cube_287658275634875.rotate_position': 6.5,
    'mihome.0.devices.cube_287658275634875.rotate_right': false,
    'mihome.0.devices.sensor_wleak_aq1_aaa000xxxxxxx.state': false,
};

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Wait until the state has the expected value */
async function waitForState(harness, id, expected, timeout = 20000) {
    const until = Date.now() + timeout;
    let state = null;
    do {
        state = await harness.states.getState(id);
        if (state && state.val === expected) {
            assert.strictEqual(state.ack, true, `${id} was not acknowledged`);
            return;
        }
        await delay(200);
    } while (Date.now() < until);

    assert.fail(`${id} is ${state ? JSON.stringify(state.val) : 'not existing'} instead of ${JSON.stringify(expected)}`);
}

tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        suite('Test with a simulated gateway', getHarness => {
            /** @type {GatewaySimulator | null} */
            let gw = null;

            after(() => {
                if (gw) {
                    gw.destroy();
                    gw = null;
                }
            });

            it('must create the states of the devices behind the gateway', async function () {
                this.timeout(120000);
                const harness = getHarness();

                await harness.changeAdapterConfig('mihome', {
                    native: { key: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF' },
                });

                await harness.startAdapterAndWait();

                gw = new GatewaySimulator();
                gw.init();

                // the adapter binds its socket after `startAdapterAndWait` returned, so the first
                // messages of the simulator are normally lost - only the repeated ones arrive
                await waitForState(harness, 'mihome.0.info.connection', true, 30000);

                // the cube adds every rotation up, so this report may arrive exactly once. Now
                // that the adapter has answered, it is known to listen and the report is not lost
                gw.sendRotate();

                for (const [id, val] of Object.entries(expectedStates)) {
                    await waitForState(harness, id, val);
                }
            });

            it('must keep the connection if the gateway rejects a command', async function () {
                this.timeout(60000);
                const harness = getHarness();
                const gateway = { model: 'gateway', sid: '81726387164871', short_id: 0 };
                const id = 'mihome.0.devices.gateway_81726387164871.rgb';

                gw.send({ cmd: 'write_ack', ...gateway, data: '{"error":"Invalid key"}' }, gw.adapter, true);
                await delay(500);
                gw.send({ cmd: 'report', ...gateway, data: { rgb: 0x64ff0000 } }, gw.adapter, true);

                // a restart of the connection takes 30 seconds
                await waitForState(harness, id, '#FF0000', 5000);
            });

            it('must detect that the gateway is gone', async function () {
                this.timeout(120000);
                const harness = getHarness();

                gw.destroy();
                gw = null;

                // the adapter waits `heartbeatTimeout` (20 s by default) for the next packet
                await waitForState(harness, 'mihome.0.info.connection', false, 60000);
            });
        });

        suite('Gateway search of the admin dialog', getHarness => {
            it('must answer several browse requests at once without crashing', async function () {
                this.timeout(60000);
                const harness = getHarness();

                // old installations store the port as string: "9898" + 1 must not become port 98981
                await harness.changeAdapterConfig('mihome', {
                    native: { key: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF', port: '9898' },
                });
                await harness.startAdapterAndWait();

                // the key table asks once per row, all at the same time; the row has no `port`, so
                // the admin cannot build the JSON and sends no message at all
                const ask = message =>
                    new Promise(resolve => harness.sendTo('mihome.0', 'browse', message, resolve));
                const answers = await Promise.all([ask(null), ask({ port: '9898', bind: '0.0.0.0' }), ask(null)]);

                for (const answer of answers) {
                    assert.ok(Array.isArray(answer), `browse answered ${JSON.stringify(answer)}`);
                }
                assert.ok(harness.isAdapterRunning(), 'the adapter terminated');
            });
        });
    },
});
