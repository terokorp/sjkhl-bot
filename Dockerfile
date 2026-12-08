
# Build stage
FROM node:22-alpine AS builder

WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm ci

# Copy source files
COPY tsconfig*.json ./
COPY src ./src

# Compile TypeScript
RUN npm run build


# Production stage
FROM node:22-alpine AS production

WORKDIR /app

ENV NODE_ENV=production

# Install production dependencies only
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy compiled application
RUN mkdir -p /app/dist
COPY --from=builder /app/dist /app/dist

# Start bot
CMD ["npm", "start"]
