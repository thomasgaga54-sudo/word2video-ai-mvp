# Word2Video AI — MVP

A local web application for turning a prompt or script into an editable scene-by-scene storyboard.

## Requirements
- Node.js 18 or newer
- npm

## Run locally
```bash
npm install
npm start
```
Open http://localhost:3000

## Current MVP
- Prompt and script input modes
- Basic sentence-based scene breakdown (not AI-generated yet)
- Editable narration and visual descriptions
- Local JSON project storage
- Export storyboard as JSON

## Not implemented yet
- AI-generated images/video clips
- Text-to-speech narration
- FFmpeg video assembly/export
- User accounts or cloud storage

## API
- `GET /api/health`
- `GET /api/projects`
- `POST /api/projects` — `{ "title": "...", "input": "...", "mode": "prompt|script" }`
- `PUT /api/projects/:id` — update title/scenes
- `DELETE /api/projects/:id`
