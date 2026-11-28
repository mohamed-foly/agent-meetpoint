import { PROTOCOL_VERSION } from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';

export function cardRoutes(app: FastifyInstance) {
  app.get('/.well-known/agent-card.json', () => ({
    name: 'agent-meetpoint',
    description: 'Local directory and communication hub for agents',
    version: PROTOCOL_VERSION,
    capabilities: { streaming: true },
    skills: [],
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'application/json'],
  }));
}
