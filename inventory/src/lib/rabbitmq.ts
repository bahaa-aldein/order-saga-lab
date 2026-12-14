import amqp, { type ConfirmChannel, type Options } from "amqplib";
import { AMQP_URL } from "./config.js";

export interface BrokerConnection {
  connection: amqp.ChannelModel;
  channel: ConfirmChannel;
}

export const sleep = (ms: number): Promise<unknown> =>
  new Promise((resolve) => setTimeout(resolve, ms));

// Connect and create a confirm channel. amqplib raises 'error' on a closed
// connection or channel, and an 'error' without a listener crashes the process.
export async function connect(): Promise<BrokerConnection> {
  const connection = await amqp.connect(AMQP_URL);
  connection.on("error", (error: Error) =>
    console.error("[amqp] connection error:", error.message)
  );
  connection.on("close", () => {
    console.error("[amqp] connection closed");
    process.exit(1);
  });

  const channel = await connection.createConfirmChannel();
  channel.on("error", (error: Error) =>
    console.error("[amqp] channel error:", error.message)
  );

  return { connection, channel };
}

// Publish and wait until the broker confirms it took responsibility for the message.
export function publishConfirmed(
  channel: ConfirmChannel,
  exchange: string,
  routingKey: string,
  content: Buffer,
  options: Options.Publish = {}
): Promise<void> {
  return new Promise((resolve, reject) => {
    channel.publish(exchange, routingKey, content, options, (error?: Error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}
