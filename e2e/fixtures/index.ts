export {
  installFakeCamera,
  getLatestFakeCameraStream,
  type FakeCameraOptions,
} from './fakeCamera';

export {
  createUser,
  createUserPair,
  createUserTrio,
  waitForAppReady,
  KNOWN_USERS,
  type UserHandle,
  type KnownUserName,
  type CreateUserOptions,
} from './userContext';

export {
  mintDevJwt,
  decodeDevJwt,
  type DevIdentity,
} from './identity';

export {
  TEST_USERS,
  TEST_ROOMS,
  ensureRoom,
  ensureAllTestRooms,
  tearDownRooms,
  type TestUser,
  type TestRoomSpec,
} from './dataSeeds';
