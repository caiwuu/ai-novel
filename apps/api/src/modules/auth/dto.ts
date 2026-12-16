import {
  IsBoolean,
  IsEmail,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";

class ChallengeProofDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  challenge?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  powSolution?: string;

  @IsOptional()
  @IsNumber()
  sliderPercent?: number;

  @IsOptional()
  @IsNumber()
  sliderDurationMs?: number;

  @IsOptional()
  @IsNumber()
  sliderMoves?: number;
}

export class RegisterDto extends ChallengeProofDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  displayName?: string;
}

export class LoginDto extends ChallengeProofDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @IsOptional()
  @IsBoolean()
  remember?: boolean;
}

export class ForgotPasswordDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class ResetPasswordDto {
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  token!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}
