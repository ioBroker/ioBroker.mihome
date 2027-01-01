import { createSocket, type Socket } from 'node:dgram';
import { EventEmitter } from 'node:events';
import { createCipheriv } from 'node:crypto';

import { Devices } from './devices';
import type { Sensor } from './Sensors/Sensor';
import type {
    HubCommand,
    HubEvents,
    HubMessage,
    HubOptions,
    PendingWrite,
    RawData,
    RawValue,
    TokenRefresh,
} from './types';

/** Multicast address of the Xiaomi gateways */
const MULTICAST_ADDRESS = '224.0.0.50';
const WHOIS_PORT = 4321;

/** A command is sent at most this many times: the first attempt and the repetitions after `Invalid key` */
const MAX_WRITE_ATTEMPTS = 3;
/** The gateway confirms a command at once. A later answer is not assigned to the command any more. */
const WRITE_ACK_TIMEOUT = 5000;
/** How long a rejected command waits for a fresh token */
const TOKEN_TIMEOUT = 3000;
/** Pause before the second repetition, so that it does not hit the same token change again */
const TOKEN_RETRY_DELAY = 1000;

/**
 * Communication with the Xiaomi gateways.
 *
 * The gateways are found via multicast, every device behind a gateway is represented by a `Sensor`
 * instance. All values are emitted as `data` events.
 */
export class Hub extends EventEmitter<HubEvents> {
    private readonly options: HubOptions;
    private readonly port: number;
    private readonly sensors: Record<string, Sensor> = {};
    /** Default key for all gateways without an own key */
    private readonly key: string | undefined;
    /** Key per gateway IP address */
    private readonly keys: Record<string, string> = {};
    /** Model per sid for the devices that do not report their model */
    private readonly sids: Record<string, string> = {};
    /** Last token per gateway IP address */
    private readonly token: Record<string, string> = {};
    /** Commands per sid that are not confirmed yet, the oldest first */
    private readonly pendingWrites = new Map<string, PendingWrite[]>();
    /** Rejected commands per gateway IP address that wait for a fresh token */
    private readonly tokenRefreshes = new Map<string, TokenRefresh>();
    private readonly iv = Buffer.from([
        0x17, 0x99, 0x6d, 0x09, 0x3d, 0x28, 0xdd, 0xb3, 0xba, 0x69, 0x5a, 0x2e, 0x6f, 0x58, 0x56, 0x2e,
    ]);
    /** Protocol version per gateway IP address */
    private readonly protoVer: Record<string, string[]> = {};

    private socket: Socket | null = null;
    private _state: 'CONNECTED' | 'CLOSED' | null = null;

    constructor(options?: HubOptions) {
        super();

        this.options = options || {};
        this.port = parseInt(this.options.port as string, 10) || 9898;
        this.key = this.options.key;

        if (this.options.keys) {
            for (let i = 0; i < this.options.keys.length; i++) {
                this.keys[this.options.keys[i].ip] = this.options.keys[i].key;
            }
        }
        if (this.options.sids) {
            for (let i = 0; i < this.options.sids.length; i++) {
                this.sids[this.options.sids[i].sid] = this.options.sids[i].model;
            }
        }
    }

    /** Major version of the protocol the gateway with this IP speaks */
    public protoMajor(ip: string): string {
        if (typeof this.protoVer[ip] !== 'object') {
            return '1'; // default protocol version.
        }
        return this.protoVer[ip][0];
    }

    /** Protocol 2.0.x delivers the values as a list of single attribute objects */
    private params2data(params: RawData[]): RawData {
        const data: RawData = {};
        for (let i = 0; i < params.length; i++) {
            for (const key in params[i]) {
                if (key === 'battery_voltage') {
                    data.voltage = params[i][key];
                } else if (key === 'energy_consumed') {
                    data.power_consumed = (params[i][key] as number) / 1000.0;
                } else if (key === 'button_0') {
                    data.channel_0 = params[i][key];
                } else if (key === 'button_1') {
                    data.channel_1 = params[i][key];
                } else if (key === 'dual_channel') {
                    if (params[i][key] === 'click') {
                        data.dual_channel = 'both_click';
                    }
                } else {
                    data[key] = params[i][key];
                }
            }
        }
        return data;
    }

    private data2params(data: RawData): RawData[] {
        const params: RawData[] = [];
        for (const k in data) {
            params.push({ [k]: data[k] });
        }
        return params;
    }

    public listen(): void {
        this.socket = createSocket('udp4');
        this.socket.on('message', (msg, rinfo) => this.onSocketMessage(msg, rinfo));
        this.socket.on('error', err => this.onError(err));
        this.socket.on('listening', () => this.onListening());
        this.socket.bind(this.port);
    }

    public stop(cb?: () => void): void {
        if (this._state === 'CLOSED') {
            return;
        }
        this._state = 'CLOSED';

        // stop the timers of all devices
        Object.keys(this.sensors).forEach(sid => this.sensors[sid].destroy());

        // forget the commands that wait for an answer or a token
        this.tokenRefreshes.forEach(refresh => refresh.timer && clearTimeout(refresh.timer));
        this.tokenRefreshes.clear();
        this.pendingWrites.clear();

        if (this.socket) {
            try {
                this.socket.removeAllListeners();
                this.socket.close(cb);
                this.socket = null;
            } catch {
                this.socket = null;
                cb?.();
            }
        } else {
            cb?.();
        }
    }

    private onListening(): void {
        this._state = 'CONNECTED';
        if (!this.socket) {
            return;
        }
        this.emit('listening', this.socket.address());
        this.socket.setBroadcast(true);
        this.socket.setMulticastTTL(128);
        try {
            if (this.options.bind && this.options.bind !== '0.0.0.0') {
                this.socket.addMembership(MULTICAST_ADDRESS, this.options.bind);
            } else {
                this.socket.addMembership(MULTICAST_ADDRESS);
            }
        } catch (err) {
            this.emit('warning', `ERROR addMembership: ${(err as Error).message}`);
        }
        const whoIsCommand = '{"cmd": "whois"}';
        this.socket.send(whoIsCommand, 0, whoIsCommand.length, WHOIS_PORT, MULTICAST_ADDRESS);
    }

    private onError(err: Error): void {
        if (this._state === 'CLOSED') {
            return;
        }
        this.emit('error', err);
    }

    private onSocketMessage(msgBuffer: Buffer, rinfo: { address: string }): void {
        if (this._state === 'CLOSED') {
            return;
        }
        let msg: HubMessage;
        try {
            msg = JSON.parse(msgBuffer.toString()) as HubMessage;

            if ((msg.model === 'gateway' || msg.model === 'acpartner.v3') && msg.sid.length < 12) {
                // Issue with missing leading zero in gateway's sid
                msg.sid = `000000000000${msg.sid}`.slice(-12);
            }
            if (msg.proto_version) {
                this.protoVer[rinfo.address] = msg.proto_version.split('.');
            }
            if (msg.params && this.protoMajor(rinfo.address) === '2') {
                // Transfer params in protocol 2.0.x to data on protocol 1.0.x
                msg.data = this.params2data(msg.params);
            }
        } catch {
            return;
        }

        // The answer to a token request contains the device list too, but the devices are already known
        let isTokenAnswer = false;
        if (msg.token) {
            isTokenAnswer =
                (msg.cmd === 'get_id_list_ack' || msg.cmd === 'discovery_rsp') &&
                !!this.tokenRefreshes.get(rinfo.address)?.requested;
            this.onToken(rinfo.address, msg.token);
        }

        let sensor = this.getSensor(msg.sid);

        if (!msg.model && msg.sid) {
            msg.model = this.sids[msg.sid];
            this.emit('debug', `Updated model: ${JSON.stringify(msg)} [${this.sids[msg.sid]}]`);
        }

        if (!sensor) {
            // {"model":"lumi.lock.v1","did":"lumi.1xxxxxxxxxxxxx8","name":"Front door lock"}
            if (!msg.model) {
                return;
            }
            try {
                if (this.options.browse) {
                    if (msg.model === 'gateway' || msg.model === 'acpartner.v3') {
                        this.emit('browse', { ip: rinfo.address });
                    }
                    return;
                }
                sensor = this.sensorFactory(msg.sid, msg.model, rinfo.address, msg.name);
            } catch (e) {
                this.emit('warning', `Could not add new sensor: ${(e as Error).message}`);
                return;
            }
        }

        if (sensor) {
            if (msg.data && typeof msg.data === 'string') {
                try {
                    msg.data = JSON.parse(msg.data) as RawData;
                } catch {
                    this.emit('warning', `Could not parse: ${msg.data as string}`);
                    msg.data = null;
                }
            }
            if (msg.cmd === 'heartbeat') {
                sensor.heartBeat(msg.token, Hub.asRawData(msg.data));
            } else {
                sensor.heartBeat();
            }

            if (this.protoMajor(rinfo.address) === '2') {
                if (msg.cmd === 'read_rsp') {
                    msg.cmd = 'read_ack';
                }
                if (msg.cmd === 'write_rsp') {
                    msg.cmd = 'write_ack';
                }
                if (msg.cmd === 'discovery_rsp') {
                    const sids: string[] = [];
                    const devList = msg.dev_list || [];
                    for (let i = 0; i < devList.length; i++) {
                        sids.push(devList[i].sid);
                    }
                    msg.data = sids;
                    msg.cmd = 'get_id_list_ack';
                }
            }

            if (msg.cmd === 'write_ack') {
                this.onWriteAck(sensor, Hub.asRawData(msg.data)?.error);
            }

            if (msg.data && !isTokenAnswer && (msg.cmd === 'report' || msg.cmd.includes('_ack'))) {
                sensor.onMessage(msg);
            }
        }

        this.emit('message', msg);
    }

    /** Encrypt the last token of this gateway with its key */
    public getKey(ip: string): string | null {
        if (!this.token[ip]) {
            return null;
        }
        try {
            const key = this.keys[ip] || this.key;
            const cipher = createCipheriv('aes-128-cbc', key as string, this.iv);
            const crypted = cipher.update(this.token[ip], 'ascii', 'hex');
            cipher.final('hex'); // Useless data, don't know why yet.
            return crypted;
        } catch (err) {
            this.emit('warning', `Cannot get Key for ${ip}: ${(err as Error).message}`);
            return null;
        }
    }

    /**
     * Send a `write` command to a device.
     *
     * The key of the command is made of the last token of the gateway. The gateway replaces the token every
     * 10 seconds and rejects a command with an old one (`Invalid key`), so the command is remembered until
     * the gateway confirms it and repeated with a fresh token if necessary.
     *
     * @param sensor the device
     * @param data the values to write, without the key
     * @param group commands of one device with the same group replace each other: only the newest is repeated
     */
    public write(sensor: Sensor, data: RawData, group: string): void {
        if (this._state === 'CLOSED') {
            return;
        }
        const isSame = (write: PendingWrite): boolean => write.sid === sensor.sid && write.group === group;

        this.pendingWrites.get(sensor.sid)?.forEach(write => {
            write.superseded ||= isSame(write);
        });
        this.tokenRefreshes.get(sensor.ip)?.writes.forEach(write => {
            write.superseded ||= isSame(write);
        });

        this.sendWrite({
            sid: sensor.sid,
            ip: sensor.ip,
            model: sensor.type,
            data,
            group,
            token: undefined,
            attempts: 0,
            sentAt: 0,
            superseded: false,
        });
    }

    /** Send the command with the current key of the gateway and wait for the confirmation */
    private sendWrite(write: PendingWrite): void {
        const key = this.getKey(write.ip);
        if (key === null && this.token[write.ip]) {
            // the configured key is unusable, `getKey` has reported it
            return;
        }

        write.token = this.token[write.ip];
        write.attempts++;
        write.sentAt = Date.now();

        const pending = this.getPendingWrites(write.sid);
        pending.push(write);
        this.pendingWrites.set(write.sid, pending);

        this.sendMessage(
            { cmd: 'write', model: write.model, sid: write.sid, short_id: 0, data: { ...write.data, key } },
            write.ip,
        );
    }

    /** Commands of the device that can still be confirmed */
    private getPendingWrites(sid: string): PendingWrite[] {
        const oldest = Date.now() - WRITE_ACK_TIMEOUT;
        return (this.pendingWrites.get(sid) || []).filter(write => write.sentAt >= oldest);
    }

    /**
     * The gateway has answered a `write` command. The answer does not tell which command it belongs to,
     * but the gateway answers in the order of the commands.
     */
    private onWriteAck(sensor: Sensor, error: RawValue): void {
        const pending = this.getPendingWrites(sensor.sid);
        const write = pending.shift();
        if (pending.length) {
            this.pendingWrites.set(sensor.sid, pending);
        } else {
            this.pendingWrites.delete(sensor.sid);
        }

        if (!error) {
            return;
        }

        const text = typeof error === 'string' ? error : JSON.stringify(error);
        const rejected = `Gateway ${sensor.ip} rejected the command for ${sensor.type} ${sensor.sid}: ${text}`;

        if (!write || !/invalid key/i.test(text)) {
            this.emit('warning', rejected);
        } else if (write.superseded) {
            this.emit('debug', `${rejected}. It is not repeated, because there is a newer command`);
        } else if (write.attempts >= MAX_WRITE_ATTEMPTS) {
            this.emit(
                'warning',
                `${rejected}. Gave up after ${write.attempts} attempts. Check the key of the gateway ${sensor.ip} in the adapter settings`,
            );
        } else if (this.token[write.ip] && this.token[write.ip] !== write.token) {
            this.emit('debug', `${rejected}. A newer token has already arrived, repeat the command`);
            this.sendWrite(write);
        } else {
            this.emit('debug', `${rejected}. Wait for a fresh token`);
            this.refreshToken(write);
        }
    }

    /** Ask the gateway for its current token and repeat the command afterwards */
    private refreshToken(write: PendingWrite): void {
        const ip = write.ip;
        const running = this.tokenRefreshes.get(ip);
        if (running) {
            running.writes.push(write);
            return;
        }

        const refresh: TokenRefresh = { writes: [write], requested: false, timer: null };
        this.tokenRefreshes.set(ip, refresh);

        const request = (): void => {
            refresh.requested = true;
            refresh.timer = setTimeout(() => {
                this.tokenRefreshes.delete(ip);
                for (const { sid, model, superseded } of refresh.writes) {
                    if (!superseded) {
                        this.emit(
                            'warning',
                            `Command for ${model} ${sid} is lost: gateway ${ip} rejected the key and did not send a new token`,
                        );
                    }
                }
            }, TOKEN_TIMEOUT);

            // without a known gateway the next heartbeat delivers the token
            const gateway = Object.values(this.sensors).find(
                sensor => sensor.ip === ip && sensor.className === 'gateway',
            );
            if (gateway) {
                const cmd = this.protoMajor(ip) === '2' ? 'discovery' : 'get_id_list';
                this.sendMessage({ cmd, sid: gateway.sid }, ip);
            }
        };

        if (write.attempts > 1) {
            refresh.timer = setTimeout(request, TOKEN_RETRY_DELAY);
        } else {
            request();
        }
    }

    /** Remember the token of a gateway and repeat the commands that wait for it */
    private onToken(ip: string, token: string): void {
        const isNew = this.token[ip] !== token;
        this.token[ip] = token;

        const refresh = this.tokenRefreshes.get(ip);
        if (!refresh || (!refresh.requested && !isNew)) {
            return;
        }
        if (refresh.timer) {
            clearTimeout(refresh.timer);
        }
        this.tokenRefreshes.delete(ip);

        for (const write of refresh.writes) {
            if (!write.superseded) {
                this.emit(
                    'debug',
                    `Repeat the command for ${write.model} ${write.sid}: the token of gateway ${ip} ${write.token === token ? 'has not changed' : 'was outdated'}`,
                );
                this.sendWrite(write);
            }
        }
    }

    public sendMessage(message: HubCommand, ip?: string): void {
        if (this._state === 'CLOSED' || !this.socket) {
            return;
        }
        if (this.protoMajor(ip || '') === '2') {
            delete message.short_id;
            if (message.data) {
                message.key = message.data.key;
                delete message.data.key;
                message.params = this.data2params(message.data);
                delete message.data;
            }
        }
        const json = JSON.stringify(message);
        this.emit('debug', `Send json: ${json}`); // Added for debugging
        this.socket.send(json, 0, json.length, this.port, ip || MULTICAST_ADDRESS);
    }

    public sensorFactory(sid: string, model: string, ip: string, name?: string): Sensor | null {
        if (this._state === 'CLOSED') {
            return null;
        }
        const dev = Object.keys(Devices).find(id => Devices[id].type === model);

        if (!dev) {
            throw new Error(`Type "${model}" is not valid, use one of  Hub::sensorTypes`);
        }

        const sensor = new Devices[dev].ClassName(sid, ip, this, model, this.options);
        this.registerSensor(sensor, name);
        return sensor;
    }

    public getSensor(sid: string): Sensor | null {
        return this.sensors[sid] || null;
    }

    public registerSensor(sensor: Sensor, name?: string): void {
        if (this._state === 'CLOSED') {
            return;
        }
        this.emit('device', sensor, name);
        this.sensors[sensor.sid] = sensor;
    }

    /** The `data` of a message is an object only for the value messages */
    private static asRawData(data: HubMessage['data']): RawData | undefined {
        return data && typeof data === 'object' && !Array.isArray(data) ? data : undefined;
    }
}
