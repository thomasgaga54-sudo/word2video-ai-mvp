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

      duration: z.number().int().min(2).max(15)

    })

  ).min(3).max(8)

});

// Create the Word2Video AI Agent

const videoAgent = new Agent({

  name: "Word2Video AI Agent",

  model: "gpt-4.1-mini",

  instructions: `

    You are a professional AI video scriptwriter.

    Your job is to turn a user's topic into a video storyboard.

    Rules:

    1. Create a clear and engaging video title.

    2. Create between 3 and 8 scenes.

    3. Give every scene a narration.

    4. Give every scene a detailed visual description.

    5. Set each scene duration between 2 and 15 seconds.

    6. Make the scenes flow naturally.

    7. Keep the content relevant to the user's topic.

    8. Do not include explanations outside the requested structure.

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
