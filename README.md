# Ask Next

A live call assistant that runs in your browser, for people who talk to engineers and are not engineers.

Open it here: https://olgakuz19.github.io/ask-next/

While you are on a call it shows:

1. Up to three questions you can ask next, in plain spoken words
2. A plain English meaning for technical terms the other side used
3. Which of your goals are still open
4. Promises and next steps
5. A short running summary

There is also a "Rescue me" button with a safe sentence for when you stumble, a cost meter, and after the call a recap with a follow up email draft.

## What you need

1. Chrome or Edge on a computer. Hearing a desktop meeting app needs Windows.
2. A Claude API key. You pay Anthropic for what you use. It is separate from a Claude subscription.
3. A headset or speakers, and a microphone.
4. Optional: a Deepgram API key, if turning speech into text on your own computer is too slow.

## How to use it

1. Open the page.
2. Choose the kind of call, say who you are meeting and list what you want to find out.
3. Paste your API key and click Start listening.
4. When the browser asks what to share:
   * Meeting in a browser tab: pick that tab and turn on Share tab audio.
   * Desktop meeting app on Windows: pick Entire screen and turn on Share system audio.
5. Allow the microphone.
6. Keep this page in its own window beside your meeting.

The first visit downloads a speech model, so open the page a few minutes before your call.

## If your computer slows down

Change Speech model to Deepgram online and paste a Deepgram API key. Deepgram then does the speech to text instead of your computer. It is a paid service that you sign up for yourself at deepgram.com. The page remembers this choice, so it skips the download next time.

## Where your information goes

1. By default, speech is turned into text on your own computer and the audio is not uploaded. If you choose Deepgram online, the call audio, yours and theirs, is sent to Deepgram.
2. The transcript and the notes you typed are sent to Anthropic so Claude can suggest questions.
3. Your API keys stay in your browser and are sent only to the service they belong to. They are kept for the tab only, unless you tick Remember.
4. The page loads its libraries from cdn.jsdelivr.net and the speech model from Hugging Face.
5. The page saves nothing after you close it, except your speech model choice if you changed it, keys you asked it to remember and files you download. Anthropic and Deepgram handle what you send them under their own terms.

## Please use it honestly

Tell the people on your call that an assistant is listening. Some places require everyone to agree. Check your employer's rules before using it for work. The page has no feature for hiding it from others.

## Limits

1. English only.
2. Automatic transcription makes mistakes, and so can Claude. Check anything important.
3. The cost meter is an estimate based on list prices at the time of writing.
4. System audio includes every sound your computer plays.

## Run it yourself

The page is plain files with no build step. Serve the folder over HTTPS, or locally:

```
python -m http.server 8130
```

Then open http://localhost:8130. GitHub Pages also works.

## License

MIT
