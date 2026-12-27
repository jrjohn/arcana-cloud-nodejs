import axios, { AxiosInstance } from 'axios';
import { injectable } from 'inversify';
import {
  ServiceCommunication,
  RepositoryCommunication,
  GetUsersParams,
  ChangePasswordData,
  LoginData,
  AuthResult
} from '../interfaces.js';
import { UserPublic, CreateUserData, UpdateUserData, UserStatus } from '../../models/user.model.js';
import { TokenPair, OAuthTokenInfo } from '../../models/oauth-token.model.js';
import { PaginatedResult } from '../../repository/user.repository.js';
import { delay } from '../../utils/helpers.js';
import { callerHeaders } from '../request-context.js';
import { APIException } from '../../utils/exceptions.js';

/** Map a downstream 4xx response to the matching APIException (null for transport errors / 5xx). */
export function toApiException(error: unknown): APIException | null {
  if (!axios.isAxiosError(error) || !error.response) return null;
  const { status, data } = error.response as { status: number; data?: { message?: string; errorCode?: string; details?: Record<string, unknown> } };
  if (status < 400 || status >= 500) return null;
  return new APIException(data?.message ?? error.message, status, data?.errorCode ?? 'UPSTREAM_ERROR', data?.details);
}

@injectable()
export class HTTPServiceCommunicationImpl implements ServiceCommunication {
  private readonly clients: AxiosInstance[];
  private currentIndex = 0;
  private readonly maxRetries = 3;
  private readonly retryDelay = 1000;

  constructor(urls: string[]) {
    this.clients = urls.map(url =>
      axios.create({
        baseURL: url,
        timeout: 30000,
        headers: { 'Content-Type': 'application/json' }
      })
    );
  }

  private getNextClient(): AxiosInstance {
    const client = this.clients[this.currentIndex];
    this.currentIndex = (this.currentIndex + 1) % this.clients.length;
    return client;
  }

  private async executeWithRetry<T>(
    operation: (client: AxiosInstance) => Promise<T>
  ): Promise<T> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      try {
        const client = this.getNextClient();
        return await operation(client);
      } catch (error) {
        // A 4xx is the downstream layer's verdict on this caller/request: surface it
        // with its real status (403 stays 403, not 500) and never retry it.
        const mapped = toApiException(error);
        if (mapped) throw mapped;
        lastError = error as Error;
        if (attempt < this.maxRetries - 1) {
          await delay(this.retryDelay * Math.pow(2, attempt));
        }
      }
    }

    throw lastError;
  }

  async getUsers(params: GetUsersParams): Promise<PaginatedResult<UserPublic>> {
    return this.executeWithRetry(async (client) => {
      const response = await client.get('/api/v1/users', { params, headers: callerHeaders() });
      return response.data.data;
    });
  }

  async getUserById(userId: number): Promise<UserPublic> {
    return this.executeWithRetry(async (client) => {
      const response = await client.get(`/api/v1/users/${userId}`, { headers: callerHeaders() });
      return response.data.data;
    });
  }

  async createUser(data: CreateUserData): Promise<UserPublic> {
    return this.executeWithRetry(async (client) => {
      const response = await client.post('/api/v1/users', data, { headers: callerHeaders() });
      return response.data.data;
    });
  }

  async updateUser(userId: number, data: UpdateUserData): Promise<UserPublic> {
    return this.executeWithRetry(async (client) => {
      const response = await client.put(`/api/v1/users/${userId}`, data, { headers: callerHeaders() });
      return response.data.data;
    });
  }

  async deleteUser(userId: number): Promise<boolean> {
    return this.executeWithRetry(async (client) => {
      await client.delete(`/api/v1/users/${userId}`, { headers: callerHeaders() });
      return true;
    });
  }

  async changePassword(userId: number, data: ChangePasswordData): Promise<boolean> {
    return this.executeWithRetry(async (client) => {
      await client.put(`/api/v1/users/${userId}/password`, data, { headers: callerHeaders() });
      return true;
    });
  }

  async verifyUser(userId: number): Promise<UserPublic> {
    return this.executeWithRetry(async (client) => {
      const response = await client.post(`/api/v1/users/${userId}/verify`, undefined, { headers: callerHeaders() });
      return response.data.data;
    });
  }

  /** The service layer takes the administrator from the forwarded token, so `changedBy` is not sent. */
  async updateUserStatus(userId: number, status: UserStatus, _changedBy: number): Promise<UserPublic> {
    return this.executeWithRetry(async (client) => {
      const response = await client.put(`/api/v1/users/${userId}/status`, { status }, { headers: callerHeaders() });
      return response.data.data;
    });
  }

  async login(data: LoginData): Promise<AuthResult> {
    return this.executeWithRetry(async (client) => {
      const response = await client.post('/api/v1/auth/login', data, { headers: callerHeaders() });
      return response.data.data;
    });
  }

  async logout(token: string): Promise<boolean> {
    return this.executeWithRetry(async (client) => {
      await client.post('/api/v1/auth/logout', { token }, { headers: callerHeaders() });
      return true;
    });
  }

  async refreshToken(refreshToken: string): Promise<TokenPair> {
    return this.executeWithRetry(async (client) => {
      const response = await client.post('/api/v1/auth/refresh', { refreshToken }, { headers: callerHeaders() });
      return response.data.data;
    });
  }

  async validateToken(token: string): Promise<UserPublic> {
    return this.executeWithRetry(async (client) => {
      const response = await client.post('/api/v1/auth/validate', { token }, { headers: callerHeaders() });
      return response.data.data;
    });
  }

  async register(data: CreateUserData): Promise<AuthResult> {
    return this.executeWithRetry(async (client) => {
      const response = await client.post('/api/v1/auth/register', data, { headers: callerHeaders() });
      return response.data.data;
    });
  }

  async revokeAllTokens(userId: number): Promise<number> {
    return this.executeWithRetry(async (client) => {
      const response = await client.post(`/api/v1/auth/tokens/revoke-all`, { userId }, { headers: callerHeaders() });
      return response.data.data.count;
    });
  }

  async getUserTokens(userId: number): Promise<OAuthTokenInfo[]> {
    return this.executeWithRetry(async (client) => {
      const response = await client.get(`/api/v1/auth/tokens/${userId}`, { headers: callerHeaders() });
      return response.data.data;
    });
  }
}

@injectable()
export class HTTPRepositoryCommunicationImpl implements RepositoryCommunication {
  private readonly clients: AxiosInstance[];
  private currentIndex = 0;
  private readonly maxRetries = 3;
  private readonly retryDelay = 1000;

  constructor(urls: string[]) { // NOSONAR typescript:S4144
    this.clients = urls.map(url =>
      axios.create({
        baseURL: url,
        timeout: 30000,
        headers: { 'Content-Type': 'application/json' }
      })
    );
  }

  private getNextClient(): AxiosInstance { // NOSONAR typescript:S4144
    const client = this.clients[this.currentIndex];
    this.currentIndex = (this.currentIndex + 1) % this.clients.length;
    return client;
  }

  private async executeWithRetry<T>( // NOSONAR typescript:S4144
    operation: (client: AxiosInstance) => Promise<T>
  ): Promise<T> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      try {
        const client = this.getNextClient();
        return await operation(client);
      } catch (error) {
        lastError = error as Error;
        if (attempt < this.maxRetries - 1) {
          await delay(this.retryDelay * Math.pow(2, attempt));
        }
      }
    }

    throw lastError;
  }

  async query<T>(entity: string, params: Record<string, unknown>): Promise<T[]> {
    return this.executeWithRetry(async (client) => {
      const response = await client.get(`/repository/${entity}`, { params });
      return response.data.data;
    });
  }

  async getById<T>(entity: string, id: number): Promise<T | null> {
    return this.executeWithRetry(async (client) => {
      const response = await client.get(`/repository/${entity}/${id}`);
      return response.data.data;
    });
  }

  async create<T>(entity: string, data: Partial<T>): Promise<T> {
    return this.executeWithRetry(async (client) => {
      const response = await client.post(`/repository/${entity}`, data);
      return response.data.data;
    });
  }

  async update<T>(entity: string, id: number, data: Partial<T>): Promise<T> {
    return this.executeWithRetry(async (client) => {
      const response = await client.put(`/repository/${entity}/${id}`, data);
      return response.data.data;
    });
  }

  async delete(entity: string, id: number): Promise<boolean> {
    return this.executeWithRetry(async (client) => {
      await client.delete(`/repository/${entity}/${id}`);
      return true;
    });
  }

  async count(entity: string, params?: Record<string, unknown>): Promise<number> {
    return this.executeWithRetry(async (client) => {
      const response = await client.get(`/repository/${entity}/count`, { params });
      return response.data.data.count;
    });
  }
}
