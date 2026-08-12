# Discord LLM Announcement Summarizer Bot

## Overview

A Discord bot that monitors **5 announcement channels** (each synchronized from a different Discord server), automatically summarizes incoming game update announcements using a **local LLM**, and sends the result to a **single Direct Message (DM)** channel.

The same DM channel also acts as an interactive chat with the LLM.

The bot communicates with a locally hosted LLM server (e.g. llama.cpp, Ollama, LM Studio, vLLM, OpenAI-compatible API, etc.).

---

# Architecture

```text
                    Discord

      Server A Announcement Channel
                  │
      Server B Announcement Channel
                  │
      Server C Announcement Channel
                  │
      Server D Announcement Channel
                  │
      Server E Announcement Channel
                  │
                  ▼
          Discord Bot (Gateway)
                  │
        Event Dispatcher / Queue
                  │
      ┌───────────┴────────────┐
      │                        │
Announcement Processor     Chat Processor
      │                        │
      └───────────┬────────────┘
                  │
            Local LLM API
                  │
          Streaming Generation
                  │
          Wait Until Complete
                  │
                  ▼
         Discord DM Channel
```

---

# Main Features

## 1. Announcement Monitoring

The bot watches exactly **5 configured channels**.

Each channel corresponds to one game.

Example:

| Channel | Game |
|----------|------|
| #game1-announcements | Game A |
| #game2-announcements | Game B |
| #game3-announcements | Game C |
| #game4-announcements | Game D |
| #game5-announcements | Game E |

When a new message arrives:

- ignore bot messages
- ignore edits (optional)
- collect:
  - message content
  - embeds
  - attachments text (optional OCR later)
  - timestamp
  - originating channel
  - originating server

---

# 2. LLM Summarization

The announcement is sent to the local LLM.

Suggested system prompt:

```
You summarize official game announcements.

Rules:

- Keep the game name.
- Keep the version number exactly.
- Convert all dates/times into Europe/Paris timezone.
- Never invent information.
- Preserve release date.
- Preserve maintenance time.
- Preserve downtime if mentioned.
- Keep important gameplay changes.
- Use bullet points.
- Be concise.
- Mention where the announcement came from.

Output format:

# Game Name

Version:
Release:
Maintenance:
Source:

Summary:
- ...
- ...
```

User prompt:

```
Summarize this official announcement.

Source:
<Game Name>

Announcement:

<raw message>
```

---

# 3. Output Formatting

Example Discord message:

```
# Honkai Star Rail

Version: 3.4

Release:
2025-04-22 12:00 (Europe/Paris)

Source:
Official Announcements

Summary

• New character added
• Story chapter
• Balance adjustments
• Bug fixes

-# TTFT: 0.42s | Prefill: 820 tok/s | Decode: 96 tok/s | Context: 6144 tokens
```

---

# 4. Performance Footer

Footer should use Discord small text formatting:

```
-# TTFT: ...
```

Metrics:

- TTFT
- Prefill tok/s
- Decode tok/s
- Context Size

Example

```
-# TTFT 0.38s | Prefill 1320 tok/s | Decode 82 tok/s | Context 8192
```

---

# 5. Chat Mode

The DM channel is also a normal chatbot.

If a message **does not originate from one of the announcement channels**, it is treated as user chat.

Flow:

```
User
↓

Discord Bot

↓

LLM

↓

Wait until complete

↓

Reply
```

No streaming.

Only send the final completed message.

---

# 6. Model Management

Slash command:

```
/models
```

Behavior:

### `/models`

Lists available models from the LLM server.

Example:

```
Available Models

• Gemma 3 12B
• Qwen3 14B
• Llama 3.3 70B
• DeepSeek R1
```

---

### `/models gemma3`

Flow:

```
Unload current model

↓

Load Gemma3

↓

Wait until ready

↓

Reply

Loaded:
Gemma3

Previous model unloaded.
```

If already loaded:

```
Gemma3 is already active.
```

---

# LLM API Layer

Abstract interface:

```text
list_models()

load_model(name)

unload_model()

generate()

health()

stats()
```

Supports any backend implementing these operations.

---

# Queue System

Only one inference at a time (recommended).

```text
Discord Event

↓

Queue

↓

Worker

↓

LLM

↓

Discord Reply
```

Advantages:

- avoids GPU overload
- preserves message order
- simplifies model switching

---

# Message Routing

```
Incoming Message

        │
        ▼

Announcement Channel?

 ├── Yes
 │
 │  Summarize
 │
 │  Send to DM
 │
 ▼

No

↓

DM Channel?

├── Yes
│
│ Chat Mode
│
▼

Ignore
```

---

# Timezone Conversion

All detected times must be converted to:

```
Europe/Paris
```

The original time may optionally be preserved:

```
Maintenance

03:00 UTC

→

05:00 Europe/Paris
```

---

# Discord Formatting

Headings:

```
# Game Name
```

Bold:

```
**Version**
```

Bullets:

```
•
```

Small footer:

```
-#
```

Never use embeds unless desired later.

---

# Error Handling

## LLM Offline

```
⚠️ Local LLM unavailable.
```

---

## Timeout

```
Generation timed out.
```

---

## Empty Response

Retry once.

If still empty:

```
The model returned no output.
```

---

## Unknown Model

```
Model not found.

Use /models to list available models.
```

---

# Configuration

Example configuration:

```yaml
discord:
  token: ...

announcement_channels:
  game1: 123456
  game2: 123456
  game3: 123456
  game4: 123456
  game5: 123456

dm_channel:
  987654321

llm:
  endpoint: http://localhost:8000
  timeout: 300
  temperature: 0.2
  max_tokens: 1024

timezone:
  Europe/Paris

queue:
  max_parallel: 1
```

---

# Suggested Project Structure

```
bot/
│
├── main.py
├── config.py
├── settings.yaml
│
├── discord/
│   ├── gateway.py
│   ├── commands.py
│   ├── events.py
│   └── formatter.py
│
├── llm/
│   ├── client.py
│   ├── models.py
│   ├── prompts.py
│   └── metrics.py
│
├── workers/
│   ├── queue.py
│   ├── summarizer.py
│   └── chat.py
│
├── utils/
│   ├── timezone.py
│   ├── parser.py
│   └── logging.py
│
└── requirements.txt
```

---

# Future Improvements

- Streaming mode (optional toggle)
- Multiple DM recipients
- Conversation memory
- RAG over previous announcements
- Automatic language detection
- Translation support
- Markdown preservation
- Duplicate announcement detection
- Caching repeated summaries
- Multi-model routing (fast model for summaries, larger model for chat)
- Web dashboard for configuration
- Metrics dashboard (Prometheus/Grafana)
- GPU usage monitoring
- Automatic model warm-up on startup
- Per-game custom summarization prompts
- Retry/backoff for transient LLM failures
- Persistent queue for crash recovery

---

# Functional Requirements

- Monitor exactly 5 announcement channels.
- Forward every new announcement to the local LLM.
- Summarize with strict preservation of:
  - game name
  - version number
  - release/update date
  - maintenance window
  - converted Europe/Paris times
- Deliver summaries to a designated DM channel.
- Allow normal LLM conversation within that DM channel.
- Wait for full generation before sending any reply (no streaming).
- Display inference metrics (TTFT, prefill throughput, decode throughput, and context size) in a Discord small-text footer.
- Provide `/models` to list available models.
- Provide `/models <name>` to unload the current model and load the requested one.
- Serialize inference requests through a queue to avoid concurrent model execution.
- Handle offline, timeout, empty-response, and unknown-model errors gracefully.
```