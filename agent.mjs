import "dotenv/config";

import { Agent, run } from "@openai/agents";

import { z } from "zod";

// Define the structure of the video plan

const VideoPlan = z.object({

  title: z.string(),

  scenes: z.array(

    z.object({

      title: z.string(),

      narration: z.string(),

      visual: z.string(),

      duration: z.number().int().min(2).max(60)

    })

  ).length(1)

});

// Create the Word2Video AI Agent

const videoAgent = new Agent({

  name: "Word2Video AI Agent",

  model: "gpt-4.1-mini",

  instructions: `

    You are a professional AI video scriptwriter.

    Your job is to turn a user's topic into a single-scene video plan.

    Rules:

    1. Create a clear and engaging video title.

    2. Produce EXACTLY ONE scene — never split the topic into multiple scenes.

    3. Put the complete narration for the whole video in that one scene's narration field.

    4. Write one detailed visual description for that scene.

    5. Set the scene duration to fit the full narration (between 2 and 60 seconds).

    6. Keep the content relevant to the user's topic.

    7. Do not include explanations outside the requested structure.

  `,

  outputType: VideoPlan

});

// Generate a video plan

export async function createVideoPlan(topic) {

  if (!process.env.OPENAI_API_KEY) {

    throw new Error("OPENAI_API_KEY is not configured.");

  }

  if (typeof topic !== "string" || !topic.trim()) {

    throw new Error("Please provide a video topic.");

  }

  const result = await run(

    videoAgent,

    `Create a video storyboard about: ${topic.trim()}`

  );

  if (!result.finalOutput) {

    throw new Error("The AI agent did not return a video plan.");

  }

  return result.finalOutput;

}
