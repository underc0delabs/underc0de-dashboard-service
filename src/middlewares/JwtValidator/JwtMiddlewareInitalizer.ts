import { DependencyManager } from "../../dependencyManager.js";
import { IAdminUserRepository } from "../../modules/adminUsers/core/repository/IAdminUserRepository.js";
import { IUserRepository } from "../../modules/users/core/repository/IMongoUserRepository.js";
import getJwtValidator from "./infrastructure/GetJwtValidator.js";
import { recordDailyActivity } from "../../modules/userActivity/recordDailyActivity.js";

const JwtMiddlewareInitializer = (dependencyManager: DependencyManager) => {
  const jwtValidator = getJwtValidator(
    dependencyManager.resolve("adminUserRepository") as IAdminUserRepository,
    dependencyManager.resolve("userRepository") as IUserRepository,
    // Actividad diaria (DAU/MAU): un upsert por usuario por día, con caché en memoria.
    recordDailyActivity
  );
  dependencyManager.register("jwtValidator", jwtValidator);
};

export default JwtMiddlewareInitializer;