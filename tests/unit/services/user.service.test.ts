import { describe, it, expect, beforeEach, vi } from 'vitest';
import bcrypt from 'bcrypt';

// Mock config and dependencies before imports
vi.mock('../../../src/config.js', () => ({
  config: {
    nodeEnv: 'testing',
    port: 3000,
    host: '0.0.0.0',
    redisUrl: null,
    corsOrigins: '*',
    logLevel: 'info',
    deploymentMode: 'monolithic',
    deploymentLayer: 'monolithic',
    communicationProtocol: 'direct'
  }
}));

vi.mock('../../../src/tasks/queue.js', () => ({
  createQueue: vi.fn(),
  createWorker: vi.fn(),
  addJob: vi.fn(),
  queues: new Map()
}));

vi.mock('../../../src/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  }
}));

vi.mock('../../../src/events/index.js', () => ({
  getEventBus: vi.fn(() => ({
    publish: vi.fn().mockResolvedValue(undefined)
  })),
  Events: {
    passwordChanged: vi.fn(() => ({ type: 'password.changed', payload: {} })),
    userVerified: vi.fn(() => ({ type: 'user.verified', payload: {} })),
    userStatusChanged: vi.fn(() => ({ type: 'user.status_changed', payload: {} }))
  }
}));

import { UserServiceImpl } from '../../../src/services/impl/user.service.impl.js';
import { Events } from '../../../src/events/index.js';
import { UserRepository } from '../../../src/repository/user.repository.js';
import { mockUser, mockCreateUserData, mockUpdateUserData, createMockUsers } from '../../fixtures.js';
import { NotFoundError, ConflictError, AuthenticationError } from '../../../src/utils/exceptions.js';
import { UserStatus } from '../../../src/models/user.model.js';

vi.mock('bcrypt');

describe('UserServiceImpl', () => {
  let service: UserServiceImpl;
  let mockRepository: UserRepository;

  beforeEach(() => {
    mockRepository = {
      save: vi.fn(),
      findById: vi.fn(),
      findByUsername: vi.fn(),
      findByEmail: vi.fn(),
      update: vi.fn(),
      deleteById: vi.fn(),
      findAll: vi.fn(),
      findAllPaginated: vi.fn(),
      count: vi.fn(),
      existsById: vi.fn(),
      updateLastLogin: vi.fn(),
      updateStatus: vi.fn()
    } as unknown as UserRepository;

    service = new UserServiceImpl(mockRepository);

    vi.mocked(bcrypt.hash).mockResolvedValue('hashed-password' as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
  });

  describe('createUser', () => {
    it('should create a new user', async () => {
      vi.mocked(mockRepository.findByUsername).mockResolvedValue(null);
      vi.mocked(mockRepository.findByEmail).mockResolvedValue(null);
      vi.mocked(mockRepository.save).mockResolvedValue(mockUser);

      const result = await service.createUser(mockCreateUserData);

      expect(mockRepository.findByUsername).toHaveBeenCalledWith(mockCreateUserData.username);
      expect(mockRepository.findByEmail).toHaveBeenCalledWith(mockCreateUserData.email);
      expect(bcrypt.hash).toHaveBeenCalledWith(mockCreateUserData.password, 12);
      expect(mockRepository.save).toHaveBeenCalled();
      expect(result).not.toHaveProperty('passwordHash');
    });

    it('should throw ConflictError if username exists', async () => {
      vi.mocked(mockRepository.findByUsername).mockResolvedValue(mockUser);

      await expect(service.createUser(mockCreateUserData)).rejects.toThrow(ConflictError);
      await expect(service.createUser(mockCreateUserData)).rejects.toThrow('Username already exists');
    });

    it('should throw ConflictError if email exists', async () => {
      vi.mocked(mockRepository.findByUsername).mockResolvedValue(null);
      vi.mocked(mockRepository.findByEmail).mockResolvedValue(mockUser);

      await expect(service.createUser(mockCreateUserData)).rejects.toThrow(ConflictError);
      await expect(service.createUser(mockCreateUserData)).rejects.toThrow('Email already exists');
    });
  });

  describe('getUserById', () => {
    it('should return user by id', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser);

      const result = await service.getUserById(1);

      expect(mockRepository.findById).toHaveBeenCalledWith(1);
      expect(result).not.toHaveProperty('passwordHash');
      expect(result.id).toBe(mockUser.id);
    });

    it('should throw NotFoundError if user not found', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(null);

      await expect(service.getUserById(999)).rejects.toThrow(NotFoundError);
      await expect(service.getUserById(999)).rejects.toThrow('User not found');
    });
  });

  describe('getUserByUsername', () => {
    it('should return user by username', async () => {
      vi.mocked(mockRepository.findByUsername).mockResolvedValue(mockUser);

      const result = await service.getUserByUsername('testuser');

      expect(mockRepository.findByUsername).toHaveBeenCalledWith('testuser');
      expect(result.username).toBe(mockUser.username);
    });

    it('should throw NotFoundError if user not found', async () => {
      vi.mocked(mockRepository.findByUsername).mockResolvedValue(null);

      await expect(service.getUserByUsername('nonexistent')).rejects.toThrow(NotFoundError);
    });
  });

  describe('getUserByEmail', () => {
    it('should return user by email', async () => {
      vi.mocked(mockRepository.findByEmail).mockResolvedValue(mockUser);

      const result = await service.getUserByEmail('test@example.com');

      expect(mockRepository.findByEmail).toHaveBeenCalledWith('test@example.com');
      expect(result.email).toBe(mockUser.email);
    });

    it('should throw NotFoundError if user not found', async () => {
      vi.mocked(mockRepository.findByEmail).mockResolvedValue(null);

      await expect(service.getUserByEmail('nonexistent@example.com')).rejects.toThrow(NotFoundError);
    });
  });

  describe('updateUser', () => {
    it('should never write privileged fields even if a caller passes them (mass assignment)', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser);
      vi.mocked(mockRepository.update).mockResolvedValue(mockUser);

      await service.updateUser(1, { firstName: 'X', role: 'ADMIN', isVerified: true, status: 'ACTIVE', passwordHash: 'h' } as never);

      expect(mockRepository.update).toHaveBeenCalledWith(1, { firstName: 'X' });
    });

    it('should update user', async () => {
      const updatedUser = { ...mockUser, ...mockUpdateUserData };
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser);
      vi.mocked(mockRepository.update).mockResolvedValue(updatedUser);

      const result = await service.updateUser(1, mockUpdateUserData);

      expect(mockRepository.update).toHaveBeenCalledWith(1, mockUpdateUserData);
      expect(result.firstName).toBe(mockUpdateUserData.firstName);
    });

    it('should throw NotFoundError if user not found', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(null);

      await expect(service.updateUser(999, mockUpdateUserData)).rejects.toThrow(NotFoundError);
    });

    it('should throw ConflictError if new email already exists', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser);
      vi.mocked(mockRepository.findByEmail).mockResolvedValue({ ...mockUser, id: 2 });

      await expect(service.updateUser(1, { email: 'existing@example.com' })).rejects.toThrow(ConflictError);
    });

    it('should allow updating to same email', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser);
      vi.mocked(mockRepository.update).mockResolvedValue(mockUser);

      await service.updateUser(1, { email: mockUser.email });

      expect(mockRepository.findByEmail).not.toHaveBeenCalled();
    });
  });

  describe('deleteUser', () => {
    it('should delete user', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser);
      vi.mocked(mockRepository.deleteById).mockResolvedValue(true);

      const result = await service.deleteUser(1);

      expect(mockRepository.deleteById).toHaveBeenCalledWith(1);
      expect(result).toBe(true);
    });

    it('should throw NotFoundError if user not found', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(null);

      await expect(service.deleteUser(999)).rejects.toThrow(NotFoundError);
    });
  });

  describe('changePassword', () => {
    it('should change password', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser);
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(mockRepository.update).mockResolvedValue(mockUser);

      const result = await service.changePassword(1, 'oldPassword', 'NewPass@123');

      expect(bcrypt.compare).toHaveBeenCalledWith('oldPassword', mockUser.passwordHash);
      expect(bcrypt.hash).toHaveBeenCalledWith('NewPass@123', 12);
      expect(result).toBe(true);
    });

    it('should throw NotFoundError if user not found', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(null);

      await expect(service.changePassword(999, 'old', 'new')).rejects.toThrow(NotFoundError);
    });

    it('should throw AuthenticationError if old password is incorrect', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser);
      vi.mocked(bcrypt.compare).mockResolvedValue(false as never);

      await expect(service.changePassword(1, 'wrongPassword', 'NewPass@123'))
        .rejects.toThrow(AuthenticationError);
    });
  });

  describe('verifyUser', () => {
    it('should verify user', async () => {
      const unverifiedUser = { ...mockUser, isVerified: false };
      const verifiedUser = { ...mockUser, isVerified: true };
      vi.mocked(mockRepository.findById).mockResolvedValue(unverifiedUser);
      vi.mocked(mockRepository.update).mockResolvedValue(verifiedUser);

      const result = await service.verifyUser(1);

      expect(mockRepository.update).toHaveBeenCalledWith(1, { isVerified: true });
      expect(result.isVerified).toBe(true);
    });

    it('should throw NotFoundError if user not found', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(null);

      await expect(service.verifyUser(999)).rejects.toThrow(NotFoundError);
    });

    it('should throw ConflictError if already verified', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser); // mockUser.isVerified = true

      await expect(service.verifyUser(1)).rejects.toThrow(ConflictError);
      await expect(service.verifyUser(1)).rejects.toThrow('User is already verified');
    });
  });

  describe('updateUserStatus', () => {
    it('should update user status', async () => {
      const suspendedUser = { ...mockUser, status: UserStatus.SUSPENDED };
      vi.mocked(mockRepository.findById).mockResolvedValue(mockUser);
      vi.mocked(mockRepository.updateStatus).mockResolvedValue(suspendedUser);

      const result = await service.updateUserStatus(1, UserStatus.SUSPENDED, 9);

      expect(mockRepository.updateStatus).toHaveBeenCalledWith(1, UserStatus.SUSPENDED);
      expect(result.status).toBe(UserStatus.SUSPENDED);
      expect(Events.userStatusChanged).toHaveBeenCalledWith({
        userId: 1, oldStatus: mockUser.status, newStatus: UserStatus.SUSPENDED, changedBy: 9
      });
    });

    it('should throw NotFoundError if user not found', async () => {
      vi.mocked(mockRepository.findById).mockResolvedValue(null);

      await expect(service.updateUserStatus(999, UserStatus.INACTIVE, 9)).rejects.toThrow(NotFoundError);
    });
  });

  describe('getUsers', () => {
    it('should return paginated users', async () => {
      const users = createMockUsers(5);
      const pagination = { page: 1, perPage: 10, total: 5, totalPages: 1 };
      vi.mocked(mockRepository.findAllPaginated).mockResolvedValue({ items: users, pagination });

      const result = await service.getUsers({ page: 1, perPage: 10 });

      expect(result.items).toHaveLength(5);
      expect(result.pagination).toEqual(pagination);
      result.items.forEach(user => {
        expect(user).not.toHaveProperty('passwordHash');
      });
    });
  });
});
