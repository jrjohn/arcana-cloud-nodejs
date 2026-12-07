import bcrypt from 'bcrypt';
import { injectable, inject } from 'inversify';
import { IUserService } from '../user.service.interface.js';
import { UserRepository } from '../../repository/user.repository.js';
import { UserFilterParams, PaginatedResult } from '../../repositories/user.repository.interface.js';
import { User, UserPublic, CreateUserData, UpdateUserData, UserStatus } from '../../models/user.model.js';
import { NotFoundError, ConflictError, AuthenticationError } from '../../utils/exceptions.js';
import { TOKENS } from '../../di/tokens.js';
import { getEventBus, Events } from '../../events/index.js';

const USER_NOT_FOUND = 'User not found';

@injectable()
export class UserServiceImpl implements IUserService {
  private readonly SALT_ROUNDS = 12;

  constructor(@inject(TOKENS.UserRepository) private readonly userDao: UserRepository) {}

  private excludePassword(user: User): UserPublic {
    const { passwordHash, ...publicUser } = user;
    return publicUser as UserPublic;
  }

  async createUser(data: CreateUserData): Promise<UserPublic> {
    const existingUsername = await this.userDao.findByUsername(data.username);
    if (existingUsername) {
      throw new ConflictError('Username already exists');
    }

    const existingEmail = await this.userDao.findByEmail(data.email);
    if (existingEmail) {
      throw new ConflictError('Email already exists');
    }

    const passwordHash = await bcrypt.hash(data.password, this.SALT_ROUNDS);

    const user = await this.userDao.save({
      ...data,
      passwordHash
    });

    return this.excludePassword(user);
  }

  async getUserById(id: number): Promise<UserPublic> {
    const user = await this.userDao.findById(id);
    if (!user) {
      throw new NotFoundError(USER_NOT_FOUND);
    }
    return this.excludePassword(user);
  }

  async getUserByUsername(username: string): Promise<UserPublic> {
    const user = await this.userDao.findByUsername(username);
    if (!user) {
      throw new NotFoundError(USER_NOT_FOUND);
    }
    return this.excludePassword(user);
  }

  async getUserByEmail(email: string): Promise<UserPublic> {
    const user = await this.userDao.findByEmail(email);
    if (!user) {
      throw new NotFoundError(USER_NOT_FOUND);
    }
    return this.excludePassword(user);
  }

  async updateUser(id: number, data: UpdateUserData): Promise<UserPublic> {
    const existingUser = await this.userDao.findById(id);
    if (!existingUser) {
      throw new NotFoundError(USER_NOT_FOUND);
    }

    if (data.email && data.email !== existingUser.email) {
      const existingEmail = await this.userDao.findByEmail(data.email);
      if (existingEmail) {
        throw new ConflictError('Email already exists');
      }
    }

    const updatedUser = await this.userDao.update(id, pickUpdatableFields(data));
    return this.excludePassword(updatedUser);
  }

  async deleteUser(id: number): Promise<boolean> {
    const user = await this.userDao.findById(id);
    if (!user) {
      throw new NotFoundError(USER_NOT_FOUND);
    }
    return this.userDao.deleteById(id);
  }

  async changePassword(id: number, oldPassword: string, newPassword: string): Promise<boolean> {
    const user = await this.userDao.findById(id);
    if (!user) {
      throw new NotFoundError(USER_NOT_FOUND);
    }

    const isValid = await bcrypt.compare(oldPassword, user.passwordHash!);
    if (!isValid) { // NOSONAR typescript:S6544 - isValid is already awaited, not a Promise
      throw new AuthenticationError('Current password is incorrect');
    }

    const passwordHash = await bcrypt.hash(newPassword, this.SALT_ROUNDS);
    await this.userDao.update(id, { passwordHash });

    // Emit password changed event
    await getEventBus().publish(
      Events.passwordChanged({
        userId: id,
        changedBy: id
      })
    );

    return true;
  }

  async verifyUser(id: number): Promise<UserPublic> {
    const user = await this.userDao.findById(id);
    if (!user) {
      throw new NotFoundError(USER_NOT_FOUND);
    }

    if (user.isVerified) {
      throw new ConflictError('User is already verified');
    }

    const updatedUser = await this.userDao.update(id, { isVerified: true });

    // Emit user verified event
    await getEventBus().publish(
      Events.userVerified({
        userId: id,
        verifiedAt: new Date()
      })
    );

    return this.excludePassword(updatedUser);
  }

  async updateUserStatus(id: number, status: UserStatus): Promise<UserPublic> {
    const user = await this.userDao.findById(id);
    if (!user) {
      throw new NotFoundError(USER_NOT_FOUND);
    }

    const oldStatus = user.status;
    const updatedUser = await this.userDao.updateStatus(id, status);

    // Emit user status changed event
    await getEventBus().publish(
      Events.userStatusChanged({
        userId: id,
        oldStatus,
        newStatus: status,
        changedBy: id // In real app, get from context
      })
    );

    return this.excludePassword(updatedUser);
  }

  async getUsers(params: UserFilterParams): Promise<PaginatedResult<UserPublic>> {
    const result = await this.userDao.findAllPaginated(params);
    return {
      items: result.items.map(user => this.excludePassword(user)),
      pagination: result.pagination
    };
  }
}

/**
 * Profile fields a user may change through updateUser. Privileged fields (role, status,
 * isVerified, passwordHash, ...) have dedicated admin-only operations and are never written
 * here, whatever the caller sends — defence in depth behind the controller's schema.
 */
const UPDATABLE_USER_FIELDS = ['email', 'firstName', 'lastName', 'phone', 'avatarUrl'] as const satisfies readonly (keyof UpdateUserData)[];

function pickUpdatableFields(data: UpdateUserData): UpdateUserData {
  const out: Record<string, unknown> = {};
  for (const key of UPDATABLE_USER_FIELDS) {
    if (data[key] !== undefined) out[key] = data[key];
  }
  return out as UpdateUserData;
}
