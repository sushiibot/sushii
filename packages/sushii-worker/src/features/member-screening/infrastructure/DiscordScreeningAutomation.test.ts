import { expect, mock, test } from "bun:test";
import type { Client } from "discord.js";
import pino from "pino";

import type { ScreenedMessage } from "../application/MemberScreeningService";
import {
  type ScreeningVerdict,
  defaultScreeningSettings,
} from "../domain/types";
import { DiscordScreeningAutomation } from "./DiscordScreeningAutomation";

function setup() {
  const member = {
    id: "3",
    joinedTimestamp: 1000,
    roles: { cache: new Map() },
    moderatable: true,
    isCommunicationDisabled: () => false,
    timeout: mock(async () => undefined),
  };
  const message = {
    author: { id: "3" },
    content: "example",
    deletable: true,
    delete: mock(async () => undefined),
  };
  const channel = {
    isTextBased: () => true,
    messages: { fetch: async () => message },
  };
  const guild = {
    id: "1",
    ownerId: "5",
    roles: { cache: new Map() },
    channels: { cache: new Map([["2", channel]]) },
    members: { fetch: async () => member },
  };
  const client = {
    user: { id: "9" },
    guilds: { cache: new Map([["1", guild]]) },
  } as unknown as Client;
  const store = {
    claim: mock(async () => true),
    finish: mock(async () => undefined),
  };
  const action = new DiscordScreeningAutomation(
    client,
    store,
    pino({ level: "silent" }),
  );
  const run = () =>
    action.run(
      {
        guildId: "1",
        channelId: "2",
        id: "4",
        author: { id: "3" },
        content: "example",
        member: { joinedAt: new Date(1000) },
      } as ScreenedMessage,
      { ...defaultScreeningSettings("1"), enabled: true, logChannelId: "2" },
      { id: 12 } as ScreeningVerdict,
      [
        { id: "promo", action: "delete", threshold: 0.9 },
        { id: "scam", action: "timeout", threshold: 0.95 },
      ],
    );
  return { member, message, store, run, guild };
}
test("rechecks staff, original content and the durable claim before acting", async () => {
  const { member, message, store, run, guild } = setup();
  guild.ownerId = "3";
  await run();
  guild.ownerId = "5";
  message.content = "edited";
  await run();
  expect(store.claim).not.toHaveBeenCalled();
  message.content = "example";
  store.claim.mockResolvedValue(false);
  await run();
  expect(member.timeout).not.toHaveBeenCalled();
  expect(message.delete).not.toHaveBeenCalled();
});
test("records independent results and never shortens an existing timeout", async () => {
  const { member, message, store, run } = setup();
  member.isCommunicationDisabled = () => true;
  await run();
  expect(member.timeout).not.toHaveBeenCalled();
  expect(message.delete).toHaveBeenCalledTimes(1);
  expect(store.finish).toHaveBeenCalledWith(
    12,
    expect.stringContaining("not applied"),
    true,
    null,
  );
});
test("a failed delete does not suppress an eligible timeout", async () => {
  const { member, message, store, run } = setup();
  message.delete.mockRejectedValue(new Error("denied"));
  await run();
  expect(member.timeout).toHaveBeenCalledWith(
    600000,
    expect.stringContaining("scam"),
  );
  expect(store.finish).toHaveBeenCalledWith(
    12,
    expect.stringContaining("not applied"),
    false,
    "9",
  );
});
