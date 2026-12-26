import { describe, expect, mock, test } from "bun:test";
import type { ButtonInteraction } from "discord.js";
import { DiscordjsError, DiscordjsErrorCodes } from "discord.js";
import pino from "pino";

import type { GiveawayEligibilityService } from "../../application/GiveawayEligibilityService";
import type { GiveawayEntryCountService } from "../../application/GiveawayEntryCountService";
import type { GiveawayEntryService } from "../../application/GiveawayEntryService";
import type { GiveawayService } from "../../application/GiveawayService";
import type { GiveawayEligibility } from "../../domain/entities/Giveaway";
import { Giveaway } from "../../domain/entities/Giveaway";
import type {
  CreateEntryResult,
  DeleteEntryResult,
} from "../../domain/repositories/GiveawayEntryRepository";
import { GiveawayButtonHandler } from "./GiveawayButtonHandler";

const GUILD_ID = "100";
const GIVEAWAY_ID = "1";
const USER_ID = "11";

function makeGiveaway(
  overrides: { isEnded?: boolean; endAt?: Date } = {},
): Giveaway {
  return new Giveaway({
    id: GIVEAWAY_ID,
    channelId: "500",
    guildId: GUILD_ID,
    hostUserId: "400",
    numWinners: 1,
    prize: "Prize",
    startAt: new Date(Date.now() - 120_000),
    endAt: overrides.endAt ?? new Date(Date.now() + 60_000),
    isEnded: overrides.isEnded ?? false,
  });
}

interface SetupOptions {
  hasEntered?: boolean;
  giveaway?: Giveaway | null;
  eligibility?: GiveawayEligibility;
  addEntry?: CreateEntryResult;
  removeEntry?: DeleteEntryResult;
  /** What the remove prompt's collector does: a click, a timeout or a failure */
  removePrompt?: "click" | "timeout" | "error";
}

function setup(options: SetupOptions = {}) {
  const giveaway =
    options.giveaway === undefined ? makeGiveaway() : options.giveaway;

  const getGiveaway = mock(async () => giveaway);
  const hasUserEntered = mock(async () => options.hasEntered ?? false);
  const addEntry = mock(async () => options.addEntry ?? "entered");
  const removeEntry = mock(async () => options.removeEntry ?? "removed");
  const checkEligibility = mock(
    async () => options.eligibility ?? { eligible: true },
  );
  const requestUpdate = mock(() => undefined);

  const handler = new GiveawayButtonHandler(
    { getGiveaway } as unknown as GiveawayService,
    {
      hasUserEntered,
      addEntry,
      removeEntry,
    } as unknown as GiveawayEntryService,
    { requestUpdate } as unknown as GiveawayEntryCountService,
    { checkEligibility } as unknown as GiveawayEligibilityService,
    pino({ level: "silent" }),
  );

  const click = { update: mock(async (_options: unknown) => undefined) };
  const awaitMessageComponent = mock(async () => {
    if (options.removePrompt === "timeout") {
      // The constructor is private in the typings, discord.js throws this
      // itself when the collector ends without a click
      const CollectorError = DiscordjsError as unknown as new (
        code: DiscordjsErrorCodes,
        reason: string,
      ) => DiscordjsError;
      throw new CollectorError(
        DiscordjsErrorCodes.InteractionCollectorError,
        "time",
      );
    }
    if (options.removePrompt === "error") {
      throw new Error("socket closed");
    }
    return click;
  });

  const promptResponse = {
    fetch: async () => ({ awaitMessageComponent }),
    delete: mock(async () => undefined),
  };

  const message = { id: GIVEAWAY_ID, guildId: GUILD_ID };
  const interaction = {
    inCachedGuild: () => true,
    guildId: GUILD_ID,
    message,
    user: { id: USER_ID },
    member: { id: USER_ID },
    reply: mock(async (_options: unknown) => promptResponse),
  };

  return {
    interaction,
    message,
    click,
    promptResponse,
    addEntry,
    removeEntry,
    requestUpdate,
    checkEligibility,
    run: () =>
      handler.handleInteraction(interaction as unknown as ButtonInteraction),
    replied: () => JSON.stringify(interaction.reply.mock.calls[0]?.[0]),
    promptUpdatedTo: () => JSON.stringify(click.update.mock.calls[0]?.[0]),
  };
}

describe("GiveawayButtonHandler entering", () => {
  test("saves the entry before confirming and asks for a count refresh", async () => {
    const { run, addEntry, requestUpdate, message, replied } = setup();

    await run();

    expect(addEntry).toHaveBeenCalledWith(GIVEAWAY_ID, USER_ID);
    expect(requestUpdate).toHaveBeenCalledWith(GIVEAWAY_ID, message);
    expect(replied()).toContain("You've entered the giveaway!");
  });

  test("tells the user when the giveaway doesn't exist", async () => {
    const { run, addEntry, replied } = setup({ giveaway: null });

    await run();

    expect(addEntry).not.toHaveBeenCalled();
    expect(replied()).toContain("Giveaway not found");
  });

  test.each([
    ["ended", makeGiveaway({ isEnded: true })],
    ["expired", makeGiveaway({ endAt: new Date(Date.now() - 1_000) })],
  ])("refuses an %s giveaway without saving", async (_name, giveaway) => {
    const { run, addEntry, checkEligibility, replied } = setup({ giveaway });

    await run();

    expect(checkEligibility).not.toHaveBeenCalled();
    expect(addEntry).not.toHaveBeenCalled();
    expect(replied()).toContain("This giveaway has already ended.");
  });

  test("gives the reason when the user isn't eligible", async () => {
    const { run, addEntry, replied } = setup({
      eligibility: {
        eligible: false,
        reason: "You need to be at least level 5",
      },
    });

    await run();

    expect(addEntry).not.toHaveBeenCalled();
    expect(replied()).toContain("You're not eligible");
    expect(replied()).toContain("You need to be at least level 5");
  });

  test("doesn't confirm an entry the giveaway ended before", async () => {
    const { run, requestUpdate, replied } = setup({ addEntry: "not_active" });

    await run();

    expect(requestUpdate).not.toHaveBeenCalled();
    expect(replied()).toContain("This giveaway has already ended.");
    expect(replied()).not.toContain("You've entered");
  });

  test("shows the remove prompt when a second click saved the entry first", async () => {
    const { run, requestUpdate, replied } = setup({
      addEntry: "already_entered",
      removePrompt: "timeout",
    });

    await run();

    expect(requestUpdate).not.toHaveBeenCalled();
    expect(replied()).toContain("You've already entered the giveaway!");
  });
});

describe("GiveawayButtonHandler removing", () => {
  test("offers to remove the entry when the user already entered", async () => {
    const { run, addEntry, replied } = setup({ hasEntered: true });

    await run();

    expect(addEntry).not.toHaveBeenCalled();
    expect(replied()).toContain("You've already entered the giveaway!");
    expect(replied()).toContain("remove_entry");
  });

  test("removes the entry and answers the remove click", async () => {
    const { run, removeEntry, requestUpdate, message, click, promptUpdatedTo } =
      setup({ hasEntered: true });

    await run();

    expect(removeEntry).toHaveBeenCalledWith(GIVEAWAY_ID, USER_ID);
    expect(requestUpdate).toHaveBeenCalledWith(GIVEAWAY_ID, message);
    // Answering the click itself is what stops "This interaction failed"
    expect(click.update).toHaveBeenCalledTimes(1);
    expect(promptUpdatedTo()).toContain("Entry deleted");
    expect(promptUpdatedTo()).toContain('"components":[]');
  });

  test("keeps the entry once the giveaway has ended", async () => {
    const { run, requestUpdate, promptUpdatedTo } = setup({
      hasEntered: true,
      removeEntry: "not_active",
    });

    await run();

    expect(requestUpdate).not.toHaveBeenCalled();
    expect(promptUpdatedTo()).toContain("can no longer be removed");
    expect(promptUpdatedTo()).not.toContain("Entry deleted");
  });

  test("still confirms when the entry was already gone", async () => {
    const { run, requestUpdate, promptUpdatedTo } = setup({
      hasEntered: true,
      removeEntry: "not_entered",
    });

    await run();

    expect(requestUpdate).not.toHaveBeenCalled();
    expect(promptUpdatedTo()).toContain("Entry deleted");
  });

  test("deletes the prompt and keeps the entry when nobody clicks", async () => {
    const { run, removeEntry, promptResponse, click } = setup({
      hasEntered: true,
      removePrompt: "timeout",
    });

    await run();

    expect(removeEntry).not.toHaveBeenCalled();
    expect(click.update).not.toHaveBeenCalled();
    expect(promptResponse.delete).toHaveBeenCalledTimes(1);
  });

  test("rethrows unexpected collector errors", async () => {
    const { run, removeEntry, promptResponse } = setup({
      hasEntered: true,
      removePrompt: "error",
    });

    await expect(run()).rejects.toThrow("socket closed");
    expect(removeEntry).not.toHaveBeenCalled();
    expect(promptResponse.delete).not.toHaveBeenCalled();
  });
});
