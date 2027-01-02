/**
 * The inverter speaks Modbus RTU. Reading is the only function which exists here, so nothing can be changed by mistake.
 */

const INVERTER = 1;
const READ_HOLDING_REGISTERS = 3;

/** The inverter, the function and the number of bytes, and behind the registers the checksum. */
const HEADER_LENGTH = 3;
const CRC_LENGTH = 2;

/** Consecutive registers which are read at once. */
export interface Block {
  first: number;
  count: number;
}

function getCrc(data: Buffer): number {
  return data.reduce((crc, byte) => {
    crc ^= byte;

    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }

    return crc;
  }, 0xffff);
}

export function encodeRequest({ first, count }: Block): Buffer {
  const request = Buffer.alloc(8);
  request.writeUInt8(INVERTER, 0);
  request.writeUInt8(READ_HOLDING_REGISTERS, 1);
  request.writeUInt16BE(first, 2);
  request.writeUInt16BE(count, 4);
  request.writeUInt16LE(getCrc(request.subarray(0, 6)), 6);

  return request;
}

/**
 * Returns undefined if this is not the complete and undamaged answer to a request for such a block.
 */
export function decodeResponse(response: Buffer, { count }: Block): number[] | undefined {
  const header = Buffer.of(INVERTER, READ_HOLDING_REGISTERS, count * 2);
  const end = HEADER_LENGTH + count * 2;

  if (
    response.length < end + CRC_LENGTH
    || !response.subarray(0, HEADER_LENGTH).equals(header)
    || response.readUInt16LE(end) !== getCrc(response.subarray(0, end))
  ) {
    return undefined;
  }

  return Array.from({ length: count }, (_, index) => response.readUInt16BE(HEADER_LENGTH + index * 2));
}
