import { AppServer, AppSession, ViewType } from '@mentra/sdk';
import path from 'path';
import express from 'express';
import { GoogleGenerativeAI } from '@google/generative-ai';

const PACKAGE_NAME = process.env.PACKAGE_NAME ?? (() => { throw new Error('PACKAGE_NAME is not set in .env file'); })();
const MENTRAOS_API_KEY = process.env.MENTRAOS_API_KEY ?? (() => { throw new Error('MENTRAOS_API_KEY is not set in .env file'); })();
const PORT = parseInt(process.env.PORT || '3000');

class ExampleMentraOSApp extends AppServer {

  // Keep track of active sessions
  private myActiveSessions: Map<string, AppSession> = new Map();
  // Keep track of SSE clients
  private sseClients: Set<express.Response> = new Set();

  constructor() {
    super({
      packageName: PACKAGE_NAME,
      apiKey: MENTRAOS_API_KEY,
      port: PORT,
      publicDir: path.join(__dirname, 'public'), // Serve files from src/public (or dist/public after build)
    });

    // Add custom routes
    const expressApp = this.getExpressApp();

    // Parse JSON bodies (though we aren't sending JSON in this simple example, it's good practice)
    expressApp.use(express.json());

    // SSE Endpoint
    expressApp.get('/events', (req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      this.sseClients.add(res);

      req.on('close', () => {
        this.sseClients.delete(res);
      });
    });
  }

  private broadcast(data: any) {
    this.sseClients.forEach(client => {
      client.write(`data: ${JSON.stringify(data)}\n\n`);
    });
  }

  protected async onSession(session: AppSession, sessionId: string, userId: string): Promise<void> { // Removed protected as it might conflict if not handled correctly, but keeping it as per original
    console.log(`New session: ${sessionId} for user ${userId}`);
    this.myActiveSessions.set(sessionId, session);

    // Show welcome message
    session.layouts.showTextWall("Fact Checker Ready!", {
      durationMs: 3000
    });

    // Handle real-time transcription
    session.events.onTranscription(async (data) => {
      if (data.isFinal && data.text.trim().length > 5) {
        console.log("Checking fact:", data.text);
        // Show status
        session.layouts.showTextWall("🤔 Fact Checking...", {
          view: ViewType.MAIN,
          durationMs: 2000
        });

        const broadcastData: any = {
          type: 'transcription',
          text: data.text,
          timestamp: Date.now()
        };
        // Broadcast initial transcription immediately
        this.broadcast({ ...broadcastData, status: 'checking' });

        try {
          const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY || '');
          const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash-lite" });

          const prompt = `
            You are a real-time fact checker for smart glasses. 
            Evaluate the following statement. 
            Return a JSON object with:
            - "verdict": One of "True", "False", "Misleading", "Unverifiable".
            - "icon": A single emoji representing the verdict (e.g., ✅, ❌, ⚠️, ❓).
            - "explanation": A very short explanation (max 10 words).
            
            Statement: "${data.text}"
            
            Respond ONLY with the JSON string.
            `;

          const result = await model.generateContent(prompt);
          const response = result.response;
          const text = response.text();

          // Clean up code blocks if present
          const jsonStr = text.replace(/```json/g, '').replace(/```/g, '').trim();
          const factCheck = JSON.parse(jsonStr);

          console.log("Verdict:", factCheck);

          // Only show on glasses if True or False (as requested)
          if (factCheck.verdict === 'True' || factCheck.verdict === 'False') {
            session.layouts.showTextWall(`${factCheck.icon} ${factCheck.verdict}\n${factCheck.explanation}`, {
              view: ViewType.MAIN,
              durationMs: 5000
            });
          } else {
            console.log("Skipping glasses display for verdict:", factCheck.verdict);
          }

          // Broadcast result (keep showing all on dashboard for context)
          this.broadcast({
            ...broadcastData,
            status: 'completed',
            verdict: factCheck.verdict,
            icon: factCheck.icon,
            explanation: factCheck.explanation
          });

        } catch (error) {
          console.error("Fact check failed:", error);
          session.layouts.showTextWall("❌ Error checking fact", {
            durationMs: 3000
          });
          this.broadcast({
            ...broadcastData,
            status: 'error',
            error: 'Failed to check fact'
          });
        }
      }
    });

    session.events.onGlassesBattery((data) => {
      console.log('Glasses battery:', data);
    });
  }

  // Handle session cleanup
  protected async onStop(sessionId: string, userId: string, reason: string): Promise<void> {
    console.log(`Session stopped: ${sessionId} (${reason})`);
    this.myActiveSessions.delete(sessionId);
  }
}

// Start the server
// DEV CONSOLE URL: https://console.mentra.glass/
// Get your webhook URL from ngrok (or whatever public URL you have)
const app = new ExampleMentraOSApp();

app.start().catch(console.error);