import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { injectable } from 'inversify';
import {
  ServiceCommunication,
  RepositoryCommunication,
  GetUsersParams,
  ChangePasswordData,
  LoginData,
  AuthResult
} from '../interfaces.js';
import { UserPublic, CreateUserData, UpdateUserData, UserStatus, UserRole } from '../../models/user.model.js';
import { TokenPair, OAuthTokenInfo } from '../../models/oauth-token.model.js';
import { fromProtoEnum, toProtoEnum } from '../../grpc/enum-names.js';
import { fromGrpcError } from '../../grpc/grpc-errors.js';
import { interLayerAuthInterceptor, loadInterLayerSecret } from '../../grpc/inter-layer-auth.js';
import { PaginatedResult } from '../../repository/user.repository.js';

@injectable()
export class GRPCServiceCommunicationImpl implements ServiceCommunication {
  private readonly clients: grpc.Client[];
  private currentIndex = 0;

  constructor(urls: string[], secret: string = loadInterLayerSecret()) {
    const packageDefinition = protoLoader.loadSync(
      './src/grpc/protos/user_service.proto',
      {
        keepCase: true,
        longs: String,
        enums: String,
        defaults: true,
        oneofs: true
      }
    );

    const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);
    const UserService = (protoDescriptor.arcana as Record<string, unknown>).UserService as grpc.ServiceClientConstructor;

    this.clients = urls.map(url =>
      new UserService(url, grpc.credentials.createInsecure(), { interceptors: [interLayerAuthInterceptor(secret)] })
    );
  }

  private getNextClient(): grpc.Client {
    const client = this.clients[this.currentIndex];
    this.currentIndex = (this.currentIndex + 1) % this.clients.length;
    return client;
  }

  private transformUser(grpcUser: Record<string, unknown>): UserPublic {
    return {
      id: grpcUser.id as number,
      username: grpcUser.username as string,
      email: grpcUser.email as string,
      firstName: (grpcUser.first_name as string) || null,
      lastName: (grpcUser.last_name as string) || null,
      phone: (grpcUser.phone as string) || null,
      avatarUrl: (grpcUser.avatar_url as string) || null,
      role: fromProtoEnum<UserRole>('USER_ROLE', grpcUser.role as string) as UserRole,
      status: fromProtoEnum<UserStatus>('USER_STATUS', grpcUser.status as string) as UserStatus,
      isVerified: grpcUser.is_verified as boolean,
      isActive: grpcUser.is_active as boolean,
      createdAt: new Date(grpcUser.created_at as string),
      updatedAt: new Date(grpcUser.updated_at as string),
      lastLoginAt: grpcUser.last_login_at ? new Date(grpcUser.last_login_at as string) : null
    };
  }

  private transformTokenInfo(grpcToken: Record<string, unknown>): OAuthTokenInfo {
    return {
      id: grpcToken.id as number,
      userId: grpcToken.user_id as number,
      tokenType: grpcToken.token_type as string,
      expiresAt: new Date(grpcToken.expires_at as string),
      clientName: (grpcToken.client_name as string) || null,
      ipAddress: (grpcToken.ip_address as string) || null,
      userAgent: (grpcToken.user_agent as string) || null,
      isRevoked: grpcToken.is_revoked as boolean,
      createdAt: new Date(grpcToken.created_at as string),
      updatedAt: new Date(grpcToken.updated_at as string)
    };
  }

  private transformPaginatedResponse(response: Record<string, unknown>): PaginatedResult<UserPublic> {
    const pagination = response.pagination as Record<string, number>;
    return {
      items: (response.users as Record<string, unknown>[]).map(u => this.transformUser(u)),
      pagination: {
        page: pagination.page,
        perPage: pagination.per_page,
        total: pagination.total,
        totalPages: pagination.total_pages
      }
    };
  }

  async getUsers(params: GetUsersParams): Promise<PaginatedResult<UserPublic>> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      const req = {
        page: params.page,
        per_page: params.perPage,
        role: params.role && toProtoEnum('USER_ROLE', params.role),
        status: params.status && toProtoEnum('USER_STATUS', params.status)
      };
      client.GetUsers(req, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(this.transformPaginatedResponse(response));
      });
    });
  }

  async getUserById(userId: number): Promise<UserPublic> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.GetUserById({ user_id: userId }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(this.transformUser(response));
      });
    });
  }

  async createUser(data: CreateUserData): Promise<UserPublic> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      const req = {
        username: data.username,
        email: data.email,
        password: data.password,
        first_name: data.firstName,
        last_name: data.lastName,
        phone: data.phone,
        role: data.role && toProtoEnum('USER_ROLE', data.role)
      };
      client.CreateUser(req, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(this.transformUser(response));
      });
    });
  }

  async updateUser(userId: number, data: UpdateUserData): Promise<UserPublic> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      const req = {
        user_id: userId,
        email: data.email,
        first_name: data.firstName,
        last_name: data.lastName,
        phone: data.phone,
        avatar_url: data.avatarUrl
      };
      client.UpdateUser(req, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(this.transformUser(response));
      });
    });
  }

  async deleteUser(userId: number): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.DeleteUser({ user_id: userId }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(response.success as boolean);
      });
    });
  }

  async changePassword(userId: number, data: ChangePasswordData): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.ChangePassword(
        { user_id: userId, old_password: data.oldPassword, new_password: data.newPassword },
        (error: Error | null, response: Record<string, unknown>) => {
          if (error) reject(fromGrpcError(error));
          else resolve(response.success as boolean);
        }
      );
    });
  }

  async verifyUser(userId: number): Promise<UserPublic> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.VerifyUser({ user_id: userId }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(this.transformUser(response));
      });
    });
  }

  async updateUserStatus(userId: number, status: UserStatus, changedBy: number): Promise<UserPublic> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.UpdateUserStatus({ user_id: userId, status: toProtoEnum('USER_STATUS', status), changed_by: changedBy }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(this.transformUser(response));
      });
    });
  }

  async login(data: LoginData): Promise<AuthResult> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      const req = {
        username_or_email: data.usernameOrEmail,
        password: data.password,
        ip_address: data.ipAddress,
        user_agent: data.userAgent
      };
      client.Login(req, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else {
          const tokens = response.tokens as Record<string, unknown>;
          resolve({
            user: this.transformUser(response.user as Record<string, unknown>),
            tokens: {
              accessToken: tokens.access_token as string,
              refreshToken: tokens.refresh_token as string,
              expiresIn: tokens.expires_in as number,
              tokenType: tokens.token_type as string
            }
          });
        }
      });
    });
  }

  async logout(token: string): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.Logout({ token }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(response.success as boolean);
      });
    });
  }

  async refreshToken(refreshToken: string): Promise<TokenPair> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.RefreshToken({ refresh_token: refreshToken }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else {
          resolve({
            accessToken: response.access_token as string,
            refreshToken: response.refresh_token as string,
            expiresIn: response.expires_in as number,
            tokenType: response.token_type as string
          });
        }
      });
    });
  }

  async validateToken(token: string): Promise<UserPublic> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.ValidateToken({ token }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(this.transformUser(response.user as Record<string, unknown>));
      });
    });
  }

  async register(data: CreateUserData): Promise<AuthResult> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      const req = {
        username: data.username,
        email: data.email,
        password: data.password,
        first_name: data.firstName,
        last_name: data.lastName
      };
      client.Register(req, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else {
          const tokens = response.tokens as Record<string, unknown>;
          resolve({
            user: this.transformUser(response.user as Record<string, unknown>),
            tokens: {
              accessToken: tokens.access_token as string,
              refreshToken: tokens.refresh_token as string,
              expiresIn: tokens.expires_in as number,
              tokenType: tokens.token_type as string
            }
          });
        }
      });
    });
  }

  async revokeAllTokens(userId: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.RevokeAllTokens({ user_id: userId }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(response.count as number);
      });
    });
  }

  async getUserTokens(userId: number): Promise<OAuthTokenInfo[]> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.GetUserTokens({ user_id: userId }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve((response.tokens as Record<string, unknown>[]).map(t => this.transformTokenInfo(t)));
      });
    });
  }
}

@injectable()
export class GRPCRepositoryCommunicationImpl implements RepositoryCommunication {
  private readonly clients: grpc.Client[];
  private currentIndex = 0;

  constructor(urls: string[], secret: string = loadInterLayerSecret()) {
    const packageDefinition = protoLoader.loadSync(
      './src/grpc/protos/repository_service.proto',
      {
        keepCase: true,
        longs: String,
        enums: String,
        defaults: true,
        oneofs: true
      }
    );

    const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);
    const RepositoryService = (protoDescriptor.arcana as Record<string, unknown>).RepositoryService as grpc.ServiceClientConstructor;

    this.clients = urls.map(url =>
      new RepositoryService(url, grpc.credentials.createInsecure(), { interceptors: [interLayerAuthInterceptor(secret)] })
    );
  }

  private getNextClient(): grpc.Client { // NOSONAR typescript:S4144
    const client = this.clients[this.currentIndex];
    this.currentIndex = (this.currentIndex + 1) % this.clients.length;
    return client;
  }

  async query<T>(entity: string, params: Record<string, unknown>): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.Query({ entity, params: JSON.stringify(params) }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(JSON.parse(response.data as string));
      });
    });
  }

  async getById<T>(entity: string, id: number): Promise<T | null> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.GetById({ entity, id }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(response.data ? JSON.parse(response.data as string) : null);
      });
    });
  }

  async create<T>(entity: string, data: Partial<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.Create({ entity, data: JSON.stringify(data) }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(JSON.parse(response.data as string));
      });
    });
  }

  async update<T>(entity: string, id: number, data: Partial<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.Update({ entity, id, data: JSON.stringify(data) }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(JSON.parse(response.data as string));
      });
    });
  }

  async delete(entity: string, id: number): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.Delete({ entity, id }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(response.success as boolean);
      });
    });
  }

  async count(entity: string, params?: Record<string, unknown>): Promise<number> {
    return new Promise((resolve, reject) => {
      const client = this.getNextClient() as grpc.Client & Record<string, CallableFunction>;
      client.Count({ entity, params: JSON.stringify(params || {}) }, (error: Error | null, response: Record<string, unknown>) => {
        if (error) reject(fromGrpcError(error));
        else resolve(response.count as number);
      });
    });
  }
}
