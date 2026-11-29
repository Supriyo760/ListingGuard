import asyncio
import os
import edge_tts

SCENES = [
    {
        "id": "scene1_problem",
        "text": "Every exchange and listing desk faces the same dilemma: evaluating new tokens is either dangerously slow or blind to covert risks. Traditional APIs offer no cryptographic proof of who generated the data, and unranked models fail without warning."
    },
    {
        "id": "scene2_intro_ui",
        "text": "Meet ListingGuard. An autonomous token-listing risk desk powered by Telegraph's decentralized intelligence market. With one click or API call, ListingGuard purchases verified intelligence from top-ranked specialist nodes."
    },
    {
        "id": "scene3_intents_receipts",
        "text": "Four independent checks run in parallel: Contract Security, Liquidity Risk, Social Manipulation, and Holder Distribution. Each node signs its payload and provides a cryptographically verifiable receipt. If a provider fails or returns unverified data, ListingGuard fails closed, ensuring your exchange never takes an unhedged risk."
    },
    {
        "id": "scene4_payments_mcp",
        "text": "ListingGuard settles automatically via Sepolia testnet escrow or zero-wallet Anjoman API keys. And with our built-in Model Context Protocol server, your AI agents in Claude or Cursor can query listing risks natively."
    },
    {
        "id": "scene5_conclusion",
        "text": "Verifiable intelligence. Cryptographic receipts. Zero guesswork. ListingGuard, built for Telegraph Season Two. Explore the code and try the live demo today."
    }
]

VOICE = "en-US-ChristopherNeural"
RATE = "+0%"
PITCH = "+0Hz"

async def main():
    os.makedirs("demo_audio", exist_ok=True)
    full_text = " ... ".join([s["text"] for s in SCENES])
    
    print(f"Generating full voiceover with voice: {VOICE}...")
    communicate = edge_tts.Communicate(full_text, VOICE, rate=RATE, pitch=PITCH)
    await communicate.save("demo_audio/full_voiceover.mp3")
    print("Saved: demo_audio/full_voiceover.mp3")

    for scene in SCENES:
        out_path = f"demo_audio/{scene['id']}.mp3"
        print(f"Generating {scene['id']}...")
        c = edge_tts.Communicate(scene["text"], VOICE, rate=RATE, pitch=PITCH)
        await c.save(out_path)
        print(f"Saved: {out_path}")

    print("All voiceover tracks successfully generated!")

if __name__ == "__main__":
    asyncio.run(main())
