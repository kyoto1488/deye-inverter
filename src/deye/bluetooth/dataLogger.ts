import { EventEmitter, once } from 'node:events';

import type { BluetoothDevice } from './bluetoothDevice.js';
import { decodeResponse, encodeRequest, type Block } from './modbus.js';

/** The characteristics of the loggers whose Bluetooth name begins with "AP_". Nobody has to pair with them. */
const COMMANDS = '0000fec7-0000-1000-8000-00805f9b34fb';
const ANSWERS = '0000fed6-0000-1000-8000-00805f9b34fb';

/** In milliseconds. All parts of an answer normally arrive within one second. */
const ANSWER_TIMEOUT = 5_000;

/**
 * An answer arrives in several parts and has no end. Sometimes it is preceded by an older one.
 */
function findValues(text: string, block: Block): number[] | undefined {
  return text.split('+ok=')
    .map((answer) => decodeResponse(Buffer.from(answer, 'hex'), block))
    .find((values) => values);
}

/**
 * The logger of the inverter. It understands lines of text, and passes the Modbus messages in them to the inverter.
 */
export class DataLogger {
  private readonly receiver = new EventEmitter<{ data: [] }>();
  private received = '';

  private constructor(private readonly device: BluetoothDevice) {}

  public static async open(device: BluetoothDevice): Promise<DataLogger> {
    const logger = new DataLogger(device);

    await device.subscribe(ANSWERS, (data) => {
      logger.received += data.toString('latin1');
      logger.receiver.emit('data');
    });

    return logger;
  }

  /**
   * Reads registers of the inverter. An answer does not tell to which block it belongs, that is why all the blocks which are
   * read need different lengths.
   */
  public async read(block: Block): Promise<number[]> {
    const request = encodeRequest(block);

    this.received = '';
    await this.device.write(COMMANDS, Buffer.from(`AT+INVDATA=${request.length},${request.toString('hex').toUpperCase()}\n`));

    while (true) {
      const values = findValues(this.received, block);

      if (values) {
        return values;
      }

      await once(this.receiver, 'data', { signal: AbortSignal.timeout(ANSWER_TIMEOUT) });
    }
  }
}
